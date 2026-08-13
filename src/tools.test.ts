import { describe, it, expect } from "vitest";
import { runTool, type ToolDeps } from "./tools.js";
import type { BookState } from "./db.js";

function makeBooks() {
  return [
    { id: 1, title: "百年孤独", author: "马尔克斯", description: "魔幻现实主义", tags: "小说", state: "available" as BookState },
    { id: 2, title: "活着", author: "余华", description: "苦难与坚韧", tags: "小说", state: "borrowed" as BookState },
  ];
}

function makeDeps(overrides: Partial<ToolDeps> = {}): ToolDeps {
  return {
    listBooks: () => makeBooks(),
    borrowBook: (id) =>
      id === 2
        ? { ok: false, message: "《活着》已经被借出了。" }
        : { ok: true, changed: true, bookId: id, message: "已帮你借出《百年孤独》。" },
    returnBook: (id) => ({ ok: true, changed: true, bookId: id, message: "已归还。" }),
    addBook: (input) => ({ ok: true, changed: true, bookId: 99, message: `已把《${input.title}》加入书架。` }),
    ...overrides,
  };
}

describe("runTool — search", () => {
  it("finds books by keyword and returns hits", () => {
    const result = runTool({ tool: "search", query: "魔幻现实主义" }, makeDeps());
    expect(result.ok).toBe(true);
    expect(result.books?.[0]?.title).toBe("百年孤独");
  });

  it("reports no hits without throwing", () => {
    const result = runTool({ tool: "search", query: "量子力学" }, makeDeps());
    expect(result.ok).toBe(false);
    expect(result.books).toEqual([]);
  });

  it("rejects an empty query", () => {
    const result = runTool({ tool: "search", query: "  " }, makeDeps());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("关键词");
  });
});

describe("runTool — borrow / return resolve titles to ids", () => {
  it("borrows by title", () => {
    const result = runTool({ tool: "borrow", query: "百年孤独" }, makeDeps());
    expect(result.ok).toBe(true);
    expect(result.changed).toBe(true);
    expect(result.bookId).toBe(1);
  });

  it("tolerates 《》 around the title", () => {
    const result = runTool({ tool: "borrow", query: "《百年孤独》" }, makeDeps());
    expect(result.ok).toBe(true);
    expect(result.bookId).toBe(1);
  });

  it("refuses a book that is already borrowed", () => {
    const result = runTool({ tool: "borrow", query: "活着" }, makeDeps());
    expect(result.ok).toBe(false);
    expect(result.changed).toBeUndefined();
  });

  it("returns a borrowed book", () => {
    const result = runTool({ tool: "return", query: "活着" }, makeDeps());
    expect(result.ok).toBe(true);
    expect(result.bookId).toBe(2);
  });

  it("reports an unknown title instead of guessing", () => {
    const result = runTool({ tool: "borrow", query: "不存在的书" }, makeDeps());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("没有找到");
  });

  it("rejects an empty title", () => {
    const result = runTool({ tool: "borrow", query: "" }, makeDeps());
    expect(result.ok).toBe(false);
  });
});

describe("runTool — add", () => {
  it("adds a book with full fields", () => {
    const result = runTool(
      { tool: "add", title: "局外人", author: "加缪", description: "荒诞主义" },
      makeDeps()
    );
    expect(result.ok).toBe(true);
    expect(result.bookId).toBe(99);
  });

  it("requires title and author", () => {
    const result = runTool({ tool: "add", title: "局外人" }, makeDeps());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("作者");
  });
});

describe("runTool — untrusted input validation", () => {
  it("rejects an unknown tool name", () => {
    const result = runTool({ tool: "drop_table", query: "x" }, makeDeps());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("不支持");
  });

  it("rejects a missing tool field", () => {
    const result = runTool({ query: "百年孤独" }, makeDeps());
    expect(result.ok).toBe(false);
  });

  it("rejects a non-object body", () => {
    const result = runTool("借百年孤独", makeDeps());
    expect(result.ok).toBe(false);
  });

  it("rejects a non-string query", () => {
    const result = runTool({ tool: "search", query: { $ne: null } }, makeDeps());
    expect(result.ok).toBe(false);
  });
});
