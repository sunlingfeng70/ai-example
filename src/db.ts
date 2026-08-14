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

const dbPath = join(dataDir, "library.db");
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
    book_id INTEGER,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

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
  /** Set when the tool actually changed a book's state. */
  changed?: boolean;
  bookId?: number;
}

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
  if (!book) return { ok: false, message: "没有找到这本书。" };
  if (book.state === "borrowed") {
    return { ok: false, message: `《${book.title}》已经被借出了。` };
  }
  transition(id, "borrowed");
  return { ok: true, changed: true, bookId: id, message: `已帮你借出《${book.title}》,记得按时归还。` };
}

export function returnBook(id: number): ToolResult {
  const book = findBookById(id);
  if (!book) return { ok: false, message: "没有找到这本书。" };
  if (book.state === "available") {
    return { ok: false, message: `《${book.title}》本来就在馆,不需要归还。` };
  }
  transition(id, "available");
  return { ok: true, changed: true, bookId: id, message: `《${book.title}》已归还入库。` };
}

export function addBook(input: { title: string; author: string; description: string; tags?: string; requestId?: string }): ToolResult {
  if (!input.title.trim()) return { ok: false, message: "加书需要书名。" };
  if (!input.author.trim()) return { ok: false, message: "加书需要作者。" };
  
  // Check idempotency key if provided
  if (input.requestId) {
    const cached = db.prepare("SELECT result_json FROM idempotency_keys WHERE request_id = ?").get(input.requestId) as { result_json: string } | undefined;
    if (cached) {
      return JSON.parse(cached.result_json) as ToolResult;
    }
  }
  
  const result = db
    .prepare("INSERT INTO books (title, author, description, tags) VALUES (?, ?, ?, ?)")
    .run(input.title.trim(), input.author.trim(), input.description.trim(), input.tags ?? "");
  const bookId = Number(result.lastInsertRowid);
  const outcome: ToolResult = { ok: true, changed: true, bookId, message: `已把《${input.title.trim()}》加入书架。` };
  
  // Store idempotency key
  if (input.requestId) {
    db.prepare("INSERT INTO idempotency_keys (request_id, tool, book_id, result_json) VALUES (?, ?, ?, ?)")
      .run(input.requestId, "add", bookId, JSON.stringify(outcome));
  }
  
  return outcome;
}