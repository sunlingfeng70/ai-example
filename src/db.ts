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
const db = new DatabaseSync(dbPath);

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
    createdAt: row.created_at,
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