import type { DatabaseSync } from "node:sqlite";
import { db } from "./db.js";
import type { ToolName } from "./interpreter.js";
import type { AgentName } from "./agents.js";
import type { SearchResult } from "./search.js";

/**
 * One model round-trip. An entry carries two: the decide phase (intent
 * routing) and the reply phase (wording), plus the rule mapping from tool
 * to agent (ADR-0005).
 */
export interface LLMInteraction {
  phase: "decide" | "reply";
  /** "openai" when a model was actually called, "local" for the stand-in. */
  provider: "openai" | "local" | "multica";
  systemPrompt: string;
  userMessage: string;
  /** Raw model output; null when the call failed or no model is configured. */
  rawOutput: string | null;
  ok: boolean;
  durationMs: number;
}

/** One chat message's full interaction record (ADR-0005). */
export interface LLMLogEntry {
  message: string;
  /** Derived from the tool by rules, never chosen by the model. */
  agent: AgentName;
  /** Null means the message was unrecognized chat. */
  intent: { tool: ToolName; query: string } | null;
  result: {
    message: string;
    changed?: boolean;
    bookId?: number;
    /** Ranked hits the query returned. Empty array means it matched nothing;
     *  undefined means the tool does not search at all. */
    books?: SearchResult[];
  };
  provider: "openai" | "local" | "multica";
  /** Empty when the message was handled entirely by local rules. */
  interactions: LLMInteraction[];
}

export interface LLMLogRow extends LLMLogEntry {
  id: number;
  createdAt: string;
}

/** Keep only the most recent N entries; oldest rows are deleted. */
const MAX_LOG_ROWS = 200;

function ensureLogTable(conn: DatabaseSync): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS llm_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message TEXT NOT NULL,
      agent TEXT NOT NULL,
      intent_tool TEXT,
      intent_query TEXT,
      result_message TEXT NOT NULL,
      result_changed INTEGER NOT NULL DEFAULT 0,
      result_book_id INTEGER,
      result_books TEXT,
      provider TEXT NOT NULL,
      interactions TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);
  // CREATE TABLE IF NOT EXISTS no-ops on pre-existing databases, so add the column separately.
  const columns = conn.prepare("PRAGMA table_info(llm_logs)").all() as { name: string }[];
  if (!columns.some((column) => column.name === "result_books")) {
    conn.exec("ALTER TABLE llm_logs ADD COLUMN result_books TEXT");
  }
}

ensureLogTable(db);

export function recordLLMLog(entry: LLMLogEntry, conn: DatabaseSync = db): number {
  ensureLogTable(conn);
  const result = conn
    .prepare(
      `INSERT INTO llm_logs
         (message, agent, intent_tool, intent_query, result_message, result_changed, result_book_id, result_books, provider, interactions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      entry.message,
      entry.agent,
      entry.intent?.tool ?? null,
      entry.intent?.query ?? null,
      entry.result.message,
      entry.result.changed ? 1 : 0,
      entry.result.bookId ?? null,
      entry.result.books ? JSON.stringify(entry.result.books) : null,
      entry.provider,
      JSON.stringify(entry.interactions)
    );
  prune(conn);
  return Number(result.lastInsertRowid);
}

function prune(conn: DatabaseSync): void {
  conn
    .prepare(`DELETE FROM llm_logs WHERE id NOT IN (SELECT id FROM llm_logs ORDER BY id DESC LIMIT ?)`)
    .run(MAX_LOG_ROWS);
}

export function listLLMLogs(limit = 50, conn: DatabaseSync = db): LLMLogRow[] {
  ensureLogTable(conn);
  const rows = conn
    .prepare(`SELECT * FROM llm_logs ORDER BY id DESC LIMIT ?`)
    .all(limit) as unknown as {
    id: number;
    message: string;
    agent: string;
    intent_tool: string | null;
    intent_query: string | null;
    result_message: string;
    result_changed: number;
    result_book_id: number | null;
    result_books: string | null;
    provider: string;
    interactions: string;
    created_at: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    message: r.message,
    agent: r.agent as AgentName,
    intent:
      r.intent_tool && r.intent_query !== null
        ? { tool: r.intent_tool as ToolName, query: r.intent_query }
        : null,
    result: {
      message: r.result_message,
      changed: r.result_changed === 1,
      bookId: r.result_book_id ?? undefined,
      books: r.result_books ? (JSON.parse(r.result_books) as SearchResult[]) : undefined,
    },
    provider: r.provider as "openai" | "local" | "multica",
    interactions: JSON.parse(r.interactions) as LLMInteraction[],
    createdAt: r.created_at + 'Z', // SQLite datetime('now') returns UTC without Z suffix
  }));
}