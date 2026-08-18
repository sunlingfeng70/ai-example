import { describe, it, expect } from "vitest";
import { runTool, type ToolDeps, type ToolIdempotencyStore, type ToolOutcome } from "./tools.js";
import type { BookState } from "./db.js";

function makeBooks() {
  return [
    { id: 1, title: "百年孤独", author: "马尔克斯", description: "魔幻现实主义", tags: "小说", state: "available" as BookState },
    { id: 2, title: "活着", author: "余华", description: "苦难与坚韧", tags: "小说", state: "borrowed" as BookState },
  ];
}

function makeIdempotencyStore(): ToolIdempotencyStore {
  const cache = new Map<string, { requestJson: string; result: ToolOutcome }>();

  return {
    lookup(tool, requestId, request) {
      const key = `${tool}:${requestId}`;
      const cached = cache.get(key);
      if (!cached) {
        return { kind: "miss" };
      }
      const requestJson = JSON.stringify(request);
      if (cached.requestJson !== requestJson) {
        return {
          kind: "conflict",
          message: `requestId ${requestId} already belongs to a different ${tool} request.`,
        };
      }
      return { kind: "replay", result: cached.result };
    },
    store(tool, requestId, request, result) {
      cache.set(`${tool}:${requestId}`, { requestJson: JSON.stringify(request), result });
    },
  };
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
    idempotency: makeIdempotencyStore(),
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
    expect(result.code).toBe("BOOK_UNAVAILABLE");
    expect(result.changed).toBeUndefined();
  });

  it("returns a borrowed book", () => {
    const result = runTool({ tool: "return", query: "活着" }, makeDeps());
    expect(result.ok).toBe(true);
    expect(result.bookId).toBe(2);
  });

  it("reports an unknown title instead of guessing", () => {
    const result = runTool({ tool: "borrow", query: "不存在的书" }, makeDeps());
    expect(result).toEqual({
      ok: false,
      code: "BOOK_NOT_FOUND",
      message: "书架上没有找到「不存在的书」这本书。",
    });
  });

  it("preserves loose title matching when exactTitle is absent", () => {
    const result = runTool({ tool: "borrow", query: "百年" }, makeDeps());
    expect(result.ok).toBe(true);
    expect(result.bookId).toBe(1);
  });

  it("requires exact equality when exactTitle is true", () => {
    const result = runTool({ tool: "borrow", query: "百年", exactTitle: true }, makeDeps());
    expect(result).toEqual({
      ok: false,
      code: "BOOK_NOT_FOUND",
      message: "书架上没有找到「百年」这本书。",
    });
  });

  it("rejects an empty title", () => {
    const result = runTool({ tool: "borrow", query: "" }, makeDeps());
    expect(result.ok).toBe(false);
  });

  it("passes requestId through borrow mutations", () => {
    let captured: { id: number; requestId?: string } | undefined;
    const result = runTool(
      { tool: "borrow", query: "百年孤独", requestId: "borrow-pass-001" },
      makeDeps({
        borrowBook: (id, requestId) => {
          captured = { id, requestId };
          return { ok: true, changed: true, bookId: id, message: "已帮你借出《百年孤独》。" };
        },
      })
    );

    expect(result.ok).toBe(true);
    expect(captured).toEqual({ id: 1, requestId: "borrow-pass-001" });
  });

  it("surfaces a structured request conflict when the same requestId carries a different borrow request", () => {
    const deps = makeDeps();

    const first = runTool(
      { tool: "borrow", query: "百年孤独", requestId: "borrow-conflict-001" },
      deps
    );
    const result = runTool(
      { tool: "borrow", query: "活着", requestId: "borrow-conflict-001" },
      deps
    );

    expect(first.ok).toBe(true);
    expect(result).toEqual({
      ok: false,
      code: "REQUEST_ID_CONFLICT",
      message: "requestId borrow-conflict-001 already belongs to a different borrow request.",
    });
  });

  it("replays a completed return result without re-running the mutation", () => {
    let calls = 0;
    const deps = makeDeps({
      returnBook: (id) => {
        calls += 1;
        return {
          ok: true,
          changed: true,
          bookId: id,
          message: "已归还。",
        };
      },
    });

    const first = runTool(
      { tool: "return", query: "活着", requestId: "return-replay-001" },
      deps
    );
    const result = runTool(
      { tool: "return", query: "活着", requestId: "return-replay-001" },
      deps
    );

    expect(first.replayed).toBeUndefined();
    expect(result).toEqual({
      ok: true,
      changed: true,
      replayed: true,
      bookId: 2,
      message: "已归还。",
    });
    expect(calls).toBe(1);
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
    expect(result.code).toBe("VALIDATION_ERROR");
    expect(result.message).toContain("作者");
  });

  it("passes requestId through add mutations", () => {
    let capturedRequestId: string | undefined;
    runTool(
      { tool: "add", title: "局外人", author: "加缪", description: "荒诞主义", requestId: "add-pass-001" },
      makeDeps({
        addBook: (input) => {
          capturedRequestId = input.requestId;
          return { ok: true, changed: true, bookId: 99, message: "已把《局外人》加入书架。" };
        },
      })
    );

    expect(capturedRequestId).toBe("add-pass-001");
  });
});

describe("runTool — untrusted input validation", () => {
  it("rejects an unknown tool name", () => {
    const result = runTool({ tool: "drop_table", query: "x" }, makeDeps());
    expect(result).toEqual({
      ok: false,
      code: "INVALID_REQUEST",
      message: "不支持的工具:drop_table。",
    });
  });

  it("rejects a missing tool field", () => {
    const result = runTool({ query: "百年孤独" }, makeDeps());
    expect(result.ok).toBe(false);
  });

  it("rejects a non-object body", () => {
    const result = runTool("借百年孤独", makeDeps());
    expect(result).toEqual({ ok: false, code: "INVALID_REQUEST", message: "请求体必须是一个 JSON 对象。" });
  });

  it("rejects a non-string query", () => {
    const result = runTool({ tool: "search", query: { $ne: null } }, makeDeps());
    expect(result.ok).toBe(false);
  });

  it("rejects a non-boolean exactTitle", () => {
    const result = runTool({ tool: "borrow", query: "百年孤独", exactTitle: "yes" }, makeDeps());
    expect(result).toEqual({ ok: false, code: "INVALID_REQUEST", message: "exactTitle 必须是布尔值。" });
  });

  it("rejects a non-string requestId", () => {
    const result = runTool({ tool: "borrow", query: "百年孤独", requestId: 1 }, makeDeps());
    expect(result).toEqual({ ok: false, code: "INVALID_REQUEST", message: "requestId 必须是字符串。" });
  });

  it("rejects an empty requestId before borrow executes", () => {
    let called = false;
    const result = runTool(
      { tool: "borrow", query: "百年孤独", requestId: "" },
      makeDeps({
        borrowBook: () => {
          called = true;
          return { ok: true, changed: true, bookId: 1, message: "should not run" };
        },
      })
    );

    expect(result).toEqual({
      ok: false,
      code: "INVALID_REQUEST",
      message: "requestId 必须是 1-128 位 ASCII 标识符。",
    });
    expect(called).toBe(false);
  });

  it("rejects a too-long requestId before add executes", () => {
    let called = false;
    const result = runTool(
      { tool: "add", title: "局外人", author: "加缪", description: "荒诞主义", requestId: "a".repeat(129) },
      makeDeps({
        addBook: () => {
          called = true;
          return { ok: true, changed: true, bookId: 99, message: "should not run" };
        },
      })
    );

    expect(result).toEqual({
      ok: false,
      code: "INVALID_REQUEST",
      message: "requestId 必须是 1-128 位 ASCII 标识符。",
    });
    expect(called).toBe(false);
  });

  it("rejects a non-ASCII requestId before return executes", () => {
    let called = false;
    const result = runTool(
      { tool: "return", query: "活着", requestId: "返还-001" },
      makeDeps({
        returnBook: () => {
          called = true;
          return { ok: true, changed: true, bookId: 2, message: "should not run" };
        },
      })
    );

    expect(result).toEqual({
      ok: false,
      code: "INVALID_REQUEST",
      message: "requestId 必须是 1-128 位 ASCII 标识符。",
    });
    expect(called).toBe(false);
  });
});
