import { describe, it, expect } from "vitest";
import { handleChat, resolveIntent, type ChatDeps } from "./chat.js";
import type { BookState } from "./db.js";
import type { ILLMProvider } from "./llm.js";

function makeBooks() {
  return [
    { id: 1, title: "百年孤独", author: "a", description: "d", tags: "小说", state: "available" as BookState },
    { id: 2, title: "活着", author: "b", description: "d", tags: "小说", state: "borrowed" as BookState },
  ];
}

function makeDeps(overrides: Partial<ChatDeps> = {}): ChatDeps {
  return {
    addBook: (input) => ({ ok: true, changed: true, bookId: 99, message: `已把《${input.title}》加入书架。` }),
    borrowBook: (id) =>
      id === 2
        ? { ok: false, message: "《活着》已经被借出了。" }
        : { ok: true, changed: true, bookId: id, message: "已帮你借出。" },
    returnBook: (id) => ({ ok: true, changed: true, bookId: id, message: "已归还。" }),
    ...overrides,
  };
}

describe("handleChat", () => {
  it("borrows an available book and marks change", () => {
    const reply = handleChat("借百年孤独", makeBooks(), makeDeps());
    expect(reply.message).toContain("借出");
    expect(reply.changed).toBe(true);
  });

  it("rejects a double borrow conversationally", () => {
    const reply = handleChat("借活着", makeBooks(), makeDeps());
    expect(reply.message).toContain("已经被借出");
    expect(reply.changed).toBeUndefined();
  });

  it("answers add-book by parsing and delegating to the injected addBook", () => {
    let captured;
    const deps = makeDeps({
      addBook: (input) => {
        captured = input;
        return { ok: true, changed: true, bookId: 99, message: "已把《局外人》加入书架。" };
      },
    });
    const reply = handleChat("加一本《局外人》,作者加缪,简介是关于荒诞的", makeBooks(), deps);
    expect(captured).toEqual({
      title: "局外人",
      author: "加缪",
      description: "关于荒诞的",
    });
    expect(reply.message).toContain("局外人");
  });

  it("explains an unrecognized message", () => {
    const reply = handleChat("你好呀", makeBooks(), makeDeps());
    expect(reply.message.length).toBeGreaterThan(0);
  });

  it("gives a clear prompt when the catalog is empty", () => {
    const reply = handleChat("推荐讲认知的书", [], makeDeps());
    expect(reply.message).toContain("空的");
  });

  it("asks to fill missing author and description when adding a book", () => {
    const reply = handleChat("加一本《局外人》", makeBooks(), makeDeps());
    expect(reply.message).toContain("缺作者");
    const reply2 = handleChat("加一本《局外人》,作者加缪", makeBooks(), makeDeps());
    expect(reply2.message).toContain("缺简介");
  });
});

describe("resolveIntent", () => {
  it("falls back to local parsing when the LLM provider is not configured", async () => {
    const provider: ILLMProvider = { configured: false, decide: async () => null };
    const intent = await resolveIntent("借百年孤独", provider);
    expect(intent).toEqual({ tool: "borrow", query: "百年孤独" });
  });

  it("prefers the LLM decision when configured", async () => {
    const provider: ILLMProvider = {
      configured: true,
      decide: async () => ({ tool: "search", query: "宇宙科幻" }),
    };
    const intent = await resolveIntent("帮我看看外太空的故事", provider);
    expect(intent).toEqual({ tool: "search", query: "宇宙科幻" });
  });
});