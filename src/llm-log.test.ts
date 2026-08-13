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