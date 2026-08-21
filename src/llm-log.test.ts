import { describe, it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { recordLLMLog, listLLMLogs, type LLMLogEntry } from "./llm-log.js";

function makeEntry(overrides: Partial<LLMLogEntry> = {}): LLMLogEntry {
  return {
    message: "借百年孤独",
    agent: "circulation",
    intent: { tool: "borrow", query: "百年孤独" },
    result: { message: "已帮你借出《百年孤独》。", changed: true, bookId: 1 },
    provider: "openai",
    interactions: [
      {
        phase: "decide",
        provider: "openai",
        systemPrompt: "routing prompt",
        userMessage: "借百年孤独",
        rawOutput: '{"tool":"borrow","query":"百年孤独"}',
        ok: true,
        durationMs: 120,
      },
    ],
    ...overrides,
  };
}

describe("llm_logs persistence", () => {
  it("round-trips an entry with its interactions", () => {
    const conn = new DatabaseSync(":memory:");
    const id = recordLLMLog(makeEntry(), conn);
    const rows = listLLMLogs(10, conn);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(id);
    expect(rows[0].message).toBe("借百年孤独");
    expect(rows[0].agent).toBe("circulation");
    expect(rows[0].intent).toEqual({ tool: "borrow", query: "百年孤独" });
    expect(rows[0].result).toEqual({ message: "已帮你借出《百年孤独》。", changed: true, bookId: 1 });
    expect(rows[0].provider).toBe("openai");
    expect(rows[0].interactions[0].rawOutput).toBe('{"tool":"borrow","query":"百年孤独"}');
    expect(rows[0].interactions[0].phase).toBe("decide");
    conn.close();
  });

  it("returns entries newest-first regardless of insert order", () => {
    const conn = new DatabaseSync(":memory:");
    recordLLMLog(makeEntry({ message: "第一条" }), conn);
    recordLLMLog(makeEntry({ message: "第二条" }), conn);
    const rows = listLLMLogs(10, conn);
    expect(rows.map((r) => r.message)).toEqual(["第二条", "第一条"]);
    conn.close();
  });

  it("persists null intent for unrecognized chat", () => {
    const conn = new DatabaseSync(":memory:");
    recordLLMLog(
      makeEntry({ message: "你好", agent: "librarian", intent: null, provider: "local", interactions: [] }),
      conn
    );
    const [row] = listLLMLogs(10, conn);
    expect(row.intent).toBeNull();
    expect(row.provider).toBe("local");
    conn.close();
  });

  it("round-trips the ranked hits a search returned", () => {
    const conn = new DatabaseSync(":memory:");
    recordLLMLog(
      makeEntry({
        message: "有没有讲人工智能的书",
        agent: "reference",
        intent: { tool: "search", query: "人工智能" },
        result: {
          message: "找到 2 本相关书籍",
          books: [
            { id: 3, title: "智能时代", author: "吴军", state: "available" },
            { id: 7, title: "深度学习", author: "伊恩·古德费洛", state: "borrowed" },
          ],
        },
      }),
      conn
    );
    const [row] = listLLMLogs(10, conn);
    expect(row.result.books).toEqual([
      { id: 3, title: "智能时代", author: "吴军", state: "available" },
      { id: 7, title: "深度学习", author: "伊恩·古德费洛", state: "borrowed" },
    ]);
    conn.close();
  });

  it("distinguishes a search that matched nothing from a tool that never searched", () => {
    const conn = new DatabaseSync(":memory:");
    recordLLMLog(
      makeEntry({
        agent: "reference",
        intent: { tool: "search", query: "量子编织" },
        result: { message: "没有找到相关的书。", books: [] },
      }),
      conn
    );
    recordLLMLog(
      makeEntry({ result: { message: "已帮你借出《百年孤独》。", changed: true, bookId: 1 } }),
      conn
    );
    const [borrowRow, searchRow] = listLLMLogs(10, conn);
    expect(searchRow.result.books).toEqual([]);
    expect(borrowRow.result.books).toBeUndefined();
    conn.close();
  });

  it("adds result_books to a database created before the column existed", () => {
    const conn = new DatabaseSync(":memory:");
    conn.exec(`
      CREATE TABLE llm_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        message TEXT NOT NULL,
        agent TEXT NOT NULL,
        intent_tool TEXT,
        intent_query TEXT,
        result_message TEXT NOT NULL,
        result_changed INTEGER NOT NULL DEFAULT 0,
        result_book_id INTEGER,
        provider TEXT NOT NULL,
        interactions TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    conn
      .prepare(
        `INSERT INTO llm_logs (message, agent, result_message, provider) VALUES ('旧记录', 'librarian', '旧结果', 'local')`
      )
      .run();

    recordLLMLog(
      makeEntry({
        message: "新记录",
        result: { message: "找到 1 本", books: [{ id: 1, title: "心流", author: "米哈里", state: "available" }] },
      }),
      conn
    );

    const rows = listLLMLogs(10, conn);
    expect(rows).toHaveLength(2);
    const [fresh, legacy] = rows;
    expect(fresh.result.books).toEqual([{ id: 1, title: "心流", author: "米哈里", state: "available" }]);
    expect(legacy.message).toBe("旧记录");
    expect(legacy.result.books).toBeUndefined();
    conn.close();
  });

  it("prunes to 200 rows", () => {
    const conn = new DatabaseSync(":memory:");
    for (let i = 0; i < 205; i++) {
      recordLLMLog(makeEntry({ message: `消息${i}` }), conn);
    }
    const rows = listLLMLogs(1000, conn);
    expect(rows).toHaveLength(200);
    expect(rows[rows.length - 1].message).toBe("消息5");
    conn.close();
  });
});