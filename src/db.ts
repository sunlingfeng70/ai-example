import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Book state machine: exactly `available` ⇄ `borrowed` (ADR-0002).
 */
export type BookState = "available" | "borrowed";

export interface Book {
  id: number;
  title: string;
  author: string;
  description: string;
  state: BookState;
  /** Tags used by the semantic-search fallback (ADR-0001). Not required to borrow. */
  tags: string;
  createdAt: string;
}

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "..", "data");
mkdirSync(dataDir, { recursive: true });

const dbPath = process.env.AI_LIBRARY_DB_PATH ?? join(dataDir, "library.db");
mkdirSync(dirname(dbPath), { recursive: true });
export const db = new DatabaseSync(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    author TEXT NOT NULL,
    description TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'borrowed')),
    tags TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS idempotency_keys (
    request_id TEXT PRIMARY KEY,
    tool TEXT NOT NULL,
    request_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

const idempotencyColumns = db.prepare("PRAGMA table_info(idempotency_keys)").all() as {
  name: string;
}[];
if (!idempotencyColumns.some((column) => column.name === "request_json")) {
  db.exec("ALTER TABLE idempotency_keys ADD COLUMN request_json TEXT NOT NULL DEFAULT '{}'");
}

function rowToBook(row: {
  id: number;
  title: string;
  author: string;
  description: string;
  state: string;
  tags: string;
  created_at: string;
}): Book {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    description: row.description,
    state: row.state as BookState,
    tags: row.tags,
    createdAt: row.created_at + 'Z', // SQLite datetime('now') returns UTC without Z suffix
  };
}

export function listBooks(): Book[] {
  const rows = db
    .prepare("SELECT * FROM books ORDER BY id ASC")
    .all() as unknown as Parameters<typeof rowToBook>[0][];
  return rows.map(rowToBook);
}

export function seedIfEmpty(seeds: { title: string; author: string; description: string; tags: string }[]): void {
  const count = db.prepare("SELECT COUNT(*) AS n FROM books").get() as { n: number };
  if (count.n > 0) return;
  const insert = db.prepare(
    "INSERT INTO books (title, author, description, tags) VALUES (?, ?, ?, ?)"
  );
  for (const b of seeds) {
    insert.run(b.title, b.author, b.description, b.tags);
  }
}

export interface ToolResult {
  ok: boolean;
  message: string;
  code?: string;
  replayed?: boolean;
  /** Set when the tool actually changed a book's state. */
  changed?: boolean;
  bookId?: number;
}

export const TOOL_ERROR_CODES = {
  INVALID_REQUEST: "INVALID_REQUEST",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  BOOK_NOT_FOUND: "BOOK_NOT_FOUND",
  BOOK_UNAVAILABLE: "BOOK_UNAVAILABLE",
  NO_RESULTS: "NO_RESULTS",
  REQUEST_ID_CONFLICT: "REQUEST_ID_CONFLICT",
} as const;

function findBookById(id: number): Book | undefined {
  const row = db.prepare("SELECT * FROM books WHERE id = ?").get(id) as
    | Parameters<typeof rowToBook>[0]
    | undefined;
  return row ? rowToBook(row) : undefined;
}

function transition(id: number, to: BookState): void {
  db.prepare("UPDATE books SET state = ? WHERE id = ?").run(to, id);
}

export function borrowBook(id: number): ToolResult {
  const book = findBookById(id);
  if (!book) return { ok: false, code: TOOL_ERROR_CODES.BOOK_NOT_FOUND, message: "没有找到这本书。" };
  if (book.state === "borrowed") {
    return { ok: false, code: TOOL_ERROR_CODES.BOOK_UNAVAILABLE, message: `《${book.title}》已经被借出了。` };
  }
  transition(id, "borrowed");
  return { ok: true, changed: true, bookId: id, message: `已帮你借出《${book.title}》,记得按时归还。` };
}

export function returnBook(id: number): ToolResult {
  const book = findBookById(id);
  if (!book) return { ok: false, code: TOOL_ERROR_CODES.BOOK_NOT_FOUND, message: "没有找到这本书。" };
  if (book.state === "available") {
    return { ok: false, code: TOOL_ERROR_CODES.BOOK_UNAVAILABLE, message: `《${book.title}》本来就在馆,不需要归还。` };
  }
  transition(id, "available");
  return { ok: true, changed: true, bookId: id, message: `《${book.title}》已归还入库。` };
}

export function addBook(input: { title: string; author: string; description: string; tags?: string; requestId?: string }): ToolResult {
  if (!input.title.trim()) return { ok: false, code: TOOL_ERROR_CODES.VALIDATION_ERROR, message: "加书需要书名。" };
  if (!input.author.trim()) return { ok: false, code: TOOL_ERROR_CODES.VALIDATION_ERROR, message: "加书需要作者。" };

  const result = db
    .prepare("INSERT INTO books (title, author, description, tags) VALUES (?, ?, ?, ?)")
    .run(input.title.trim(), input.author.trim(), input.description.trim(), input.tags ?? "");
  const bookId = Number(result.lastInsertRowid);
  const outcome: ToolResult = { ok: true, changed: true, bookId, message: `已把《${input.title.trim()}》加入书架。` };
  return outcome;
}

interface IdempotencyRow {
  request_json: string;
  result_json: string;
}

export function requestIdConflictMessage(tool: string, requestId: string): string {
  return `requestId ${requestId} already belongs to a different ${tool} request.`;
}

function conflictResult(tool: string, requestId: string): ToolResult {
  return {
    ok: false,
    code: TOOL_ERROR_CODES.REQUEST_ID_CONFLICT,
    message: requestIdConflictMessage(tool, requestId),
  };
}

function readIdempotencyRow(requestId: string): IdempotencyRow | undefined {
  const row = db.prepare("SELECT request_json, result_json FROM idempotency_keys WHERE request_id = ?").get(requestId) as
    | IdempotencyRow
    | undefined;
  return row;
}

function writeIdempotencyRow(requestId: string, tool: string, requestJson: string, resultJson: string): void {
  db.prepare(
    "INSERT INTO idempotency_keys (request_id, tool, request_json, result_json) VALUES (?, ?, ?, ?)"
  ).run(requestId, tool, requestJson, resultJson);
}

function replayResult<T extends ToolResult>(resultJson: string): T {
  return { ...(JSON.parse(resultJson) as T), replayed: true };
}

export type IdempotencyCheck<T> =
  | { kind: "miss" }
  | { kind: "conflict"; message: string }
  | { kind: "replay"; result: T };

export function checkIdempotency<T>(
  requestId: string | undefined,
  tool: string,
  request: unknown
): IdempotencyCheck<T> {
  if (!requestId) {
    return { kind: "miss" };
  }
  const requestJson = JSON.stringify(request);
  const cached = readIdempotencyRow(requestId);
  if (!cached) {
    return { kind: "miss" };
  }
  if (cached.request_json !== requestJson) {
    return { kind: "conflict", message: requestIdConflictMessage(tool, requestId) };
  }
  return { kind: "replay", result: JSON.parse(cached.result_json) as T };
}

export function storeIdempotencyResult(
  requestId: string | undefined,
  tool: string,
  request: unknown,
  result: unknown
): void {
  if (!requestId) {
    return;
  }
  writeIdempotencyRow(requestId, tool, JSON.stringify(request), JSON.stringify(result));
}

function runIdempotent<T extends ToolResult>(
  requestId: string | undefined,
  tool: string,
  request: unknown,
  execute: () => T
): T {
  const state = checkIdempotency<T>(requestId, tool, request);
  if (state.kind === "conflict") {
    return conflictResult(tool, requestId as string) as T;
  }
  if (state.kind === "replay") {
    return { ...state.result, replayed: true };
  }
  const result = execute();
  storeIdempotencyResult(requestId, tool, request, result);
  return result;
}

export function withIdempotency<T extends ToolResult>(
  requestId: string | undefined,
  tool: string,
  request: unknown,
  execute: () => T
): T {
  return runIdempotent(requestId, tool, request, execute);
}

export async function withIdempotencyAsync<T extends ToolResult>(
  requestId: string | undefined,
  tool: string,
  request: unknown,
  execute: () => Promise<T>
): Promise<T> {
  const state = checkIdempotency<T>(requestId, tool, request);
  if (state.kind === "conflict") {
    return conflictResult(tool, requestId as string) as T;
  }
  if (state.kind === "replay") {
    return { ...state.result, replayed: true };
  }
  const result = await execute();
  storeIdempotencyResult(requestId, tool, request, result);
  return result;
}
