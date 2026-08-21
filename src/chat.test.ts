import { describe, it, expect } from "vitest";
import { handleChat, handleChatMessage, resolveIntent, type ChatDeps } from "./chat.js";
import type { BookState } from "./db.js";
import type { ILLMProvider, LLMReplyInput } from "./llm.js";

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

  it("carries the ranked search hits alongside the prose reply", () => {
    const reply = handleChat("推荐讲小说的书", makeBooks(), makeDeps());
    expect(reply.books).toEqual([
      { id: 1, title: "百年孤独", author: "a", state: "available" },
      { id: 2, title: "活着", author: "b", state: "borrowed" },
    ]);
  });

  it("reports an empty hit list when a search matches nothing", () => {
    const reply = handleChat("推荐讲量子编织的书", makeBooks(), makeDeps());
    expect(reply.books).toEqual([]);
  });

  it("leaves hits undefined for tools that do not search", () => {
    const reply = handleChat("借百年孤独", makeBooks(), makeDeps());
    expect(reply.books).toBeUndefined();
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

  it("exposes the routed intent and agent for logging (ADR-0005)", () => {
    const reply = handleChat("借百年孤独", makeBooks(), makeDeps());
    expect(reply.intent).toEqual({ tool: "borrow", query: "百年孤独" });
    expect(reply.agent).toBe("circulation");
  });

  it("routes unrecognized chat to the librarian for logging (ADR-0005)", () => {
    const reply = handleChat("你好呀", makeBooks(), makeDeps());
    expect(reply.intent).toBeNull();
    expect(reply.agent).toBe("librarian");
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
    const provider: ILLMProvider = { configured: false, decide: async () => null, reply: async () => null };
    const intent = await resolveIntent("借百年孤独", provider);
    expect(intent).toEqual({ tool: "borrow", query: "百年孤独" });
  });

  it("prefers the LLM decision when configured", async () => {
    const provider: ILLMProvider = {
      configured: true,
      decide: async () => ({ tool: "search", query: "宇宙科幻" }),
      reply: async () => null,
    };
    const intent = await resolveIntent("帮我看看外太空的故事", provider);
    expect(intent).toEqual({ tool: "search", query: "宇宙科幻" });
  });
});

describe("handleChatMessage", () => {
  it("replaces the local reply with the LLM-generated one when configured", async () => {
    const provider: ILLMProvider = {
      configured: true,
      decide: async () => ({ tool: "borrow", query: "百年孤独" }),
      reply: async () => "好的,《百年孤独》已经帮你借好啦,记得及时归还!",
    };
    const reply = await handleChatMessage("借百年孤独", makeBooks(), makeDeps(), provider);
    expect(reply.message).toBe("好的,《百年孤独》已经帮你借好啦,记得及时归还!");
    expect(reply.changed).toBe(true);
    expect(reply.bookId).toBe(1);
  });

  it("keeps the local reply when the LLM fails to generate one", async () => {
    const provider: ILLMProvider = {
      configured: true,
      decide: async () => ({ tool: "borrow", query: "百年孤独" }),
      reply: async () => null,
    };
    const reply = await handleChatMessage("借百年孤独", makeBooks(), makeDeps(), provider);
    expect(reply.message).toContain("借出");
    expect(reply.changed).toBe(true);
  });

  it("runs find-then-borrow as one sequenced action", async () => {
    const books = makeBooks();
    const reply = await handleChatMessage("帮我找一本讲小说百年孤独的书,然后借了它", books, makeDeps());
    expect(reply.changed).toBe(true);
    expect(reply.bookId).toBe(1);
  });

  it("does not lend when the find step yields no hits", async () => {
    const reply = await handleChatMessage("帮我找一本讲量子力学的书,然后借了它", makeBooks(), makeDeps());
    expect(reply.changed).toBeUndefined();
    expect(reply.message).toContain("没找到");
  });

  it("feeds circulation only title+state context to the LLM", async () => {
    let capturedInput: LLMReplyInput | undefined;
    const provider: ILLMProvider = {
      configured: true,
      decide: async () => ({ tool: "borrow", query: "百年孤独" }),
      reply: async (input) => {
        capturedInput = input;
        return null;
      },
    };
    await handleChatMessage("借百年孤独", makeBooks(), makeDeps(), provider);
    expect(capturedInput?.agent).toBe("circulation");
    for (const b of capturedInput?.books ?? []) {
      expect(b).toHaveProperty("title");
      expect(b).not.toHaveProperty("description");
      expect(b).not.toHaveProperty("tags");
    }
  });

  it("routes add to the librarian agent with full context", async () => {
    let capturedInput: LLMReplyInput | undefined;
    const provider: ILLMProvider = {
      configured: true,
      decide: async () => ({ tool: "add", query: "《局外人》,作者加缪,简介讲荒诞" }),
      reply: async (input) => {
        capturedInput = input;
        return null;
      },
    };
    await handleChatMessage("加一本《局外人》", makeBooks(), makeDeps(), provider);
    expect(capturedInput?.agent).toBe("librarian");
    expect(capturedInput?.books[0]).toHaveProperty("description");
  });
});