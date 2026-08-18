import type { Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "./server.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeChatIdempotencyStore() {
  const cache = new Map<string, { requestJson: string; result: unknown }>();

  return {
    lookup<T>(requestId: string, request: unknown) {
      const cached = cache.get(requestId);
      if (!cached) {
        return { kind: "miss" } as const;
      }
      const requestJson = JSON.stringify(request);
      if (cached.requestJson !== requestJson) {
        return {
          kind: "conflict",
          message: `requestId ${requestId} already belongs to a different chat request.`,
        } as const;
      }
      return { kind: "replay", result: cached.result as T } as const;
    },
    store(requestId: string, request: unknown, result: unknown) {
      cache.set(requestId, { requestJson: JSON.stringify(request), result });
    },
  };
}

async function listen(app: ReturnType<typeof createApp>): Promise<{ server: Server; baseUrl: string }> {
  return await new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("expected an ephemeral TCP port");
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function postJson(baseUrl: string, path: string, body: unknown): Promise<{ status: number; json: unknown }> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  return {
    status: response.status,
    json: await response.json(),
  };
}

describe("POST /api/chat requestId replay", () => {
  const servers = new Set<Server>();

  afterEach(async () => {
    await Promise.all(
      [...servers].map(
        (server) =>
          new Promise<void>((resolve, reject) => {
            server.close((error) => {
              if (error) {
                reject(error);
                return;
              }
              resolve();
            });
          })
      )
    );
    servers.clear();
  });

  it("replays the completed full reply for the same requestId and message without rerunning chat", async () => {
    let resolveIntentCalls = 0;
    let handleChatMessageCalls = 0;
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: makeChatIdempotencyStore(),
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => {
        handleChatMessageCalls += 1;
        return { message: "推荐《认知心理学》,很适合入门。", agent: "reference", intent: { tool: "search", query: "认知心理学" } };
      },
      recordLLMLog: () => 7,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const first = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-replay-001",
    });
    const second = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-replay-001",
    });

    expect(first.status).toBe(200);
    expect(first.json).toEqual({
      reply: {
        message: "推荐《认知心理学》,很适合入门。",
        agent: "reference",
        intent: { tool: "search", query: "认知心理学" },
        logId: 7,
      },
    });
    expect(second.status).toBe(200);
    expect(second.json).toEqual({
      reply: {
        message: "推荐《认知心理学》,很适合入门。",
        agent: "reference",
        intent: { tool: "search", query: "认知心理学" },
        logId: 7,
        replayed: true,
      },
    });
    expect(resolveIntentCalls).toBe(1);
    expect(handleChatMessageCalls).toBe(1);
  });

  it("returns HTTP 400 when the same requestId carries a different normalized chat request", async () => {
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: makeChatIdempotencyStore(),
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => ({ tool: "search", query: "认知心理学" }),
      handleChatMessage: async () => ({ message: "推荐《认知心理学》,很适合入门。", agent: "reference", intent: { tool: "search", query: "认知心理学" } }),
      recordLLMLog: () => 8,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const first = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-conflict-001",
    });
    const second = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本科幻小说",
      requestId: "chat-conflict-001",
    });

    expect(first.status).toBe(200);
    expect(second.status).toBe(400);
    expect(second.json).toEqual({
      error: {
        code: "REQUEST_ID_CONFLICT",
        message: "requestId chat-conflict-001 already belongs to a different chat request.",
      },
    });
  });

  it("coalesces concurrent identical chat requests so only one execution runs", async () => {
    let resolveIntentCalls = 0;
    let handleChatMessageCalls = 0;
    const started = deferred<void>();
    const release = deferred<void>();
    const followerLookedUp = deferred<void>();
    const chatIdempotency = makeChatIdempotencyStore();
    let lookupCalls = 0;
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: {
        lookup(requestId, request) {
          lookupCalls += 1;
          if (lookupCalls === 2) {
            followerLookedUp.resolve();
          }
          return chatIdempotency.lookup(requestId, request);
        },
        store: chatIdempotency.store,
      },
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => {
        handleChatMessageCalls += 1;
        started.resolve();
        await release.promise;
        return { message: "推荐《认知心理学》,很适合入门。", agent: "reference", intent: { tool: "search", query: "认知心理学" } };
      },
      recordLLMLog: () => 12,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const owner = postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-concurrent-001",
    });
    await started.promise;
    const follower = postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-concurrent-001",
    });
    release.resolve();

    const [first, second] = await Promise.all([owner, follower]);

    expect(first.status).toBe(200);
    expect(first.json).toEqual({
      reply: {
        message: "推荐《认知心理学》,很适合入门。",
        agent: "reference",
        intent: { tool: "search", query: "认知心理学" },
        logId: 12,
      },
    });
    expect(second.status).toBe(200);
    expect(second.json).toEqual({
      reply: {
        message: "推荐《认知心理学》,很适合入门。",
        agent: "reference",
        intent: { tool: "search", query: "认知心理学" },
        logId: 12,
        replayed: true,
      },
    });
    expect(resolveIntentCalls).toBe(1);
    expect(handleChatMessageCalls).toBe(1);
  });

  it("returns REQUEST_ID_CONFLICT while a different chat payload is still in flight", async () => {
    let resolveIntentCalls = 0;
    const started = deferred<void>();
    const release = deferred<void>();
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: makeChatIdempotencyStore(),
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => {
        started.resolve();
        await release.promise;
        return { message: "推荐《认知心理学》,很适合入门。", agent: "reference", intent: { tool: "search", query: "认知心理学" } };
      },
      recordLLMLog: () => 13,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const first = postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-inflight-conflict-001",
    });
    await started.promise;
    const conflict = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本科幻小说",
      requestId: "chat-inflight-conflict-001",
    });
    release.resolve();
    const owner = await first;

    expect(owner.status).toBe(200);
    expect(conflict.status).toBe(400);
    expect(conflict.json).toEqual({
      error: {
        code: "REQUEST_ID_CONFLICT",
        message: "requestId chat-inflight-conflict-001 already belongs to a different chat request.",
      },
    });
    expect(resolveIntentCalls).toBe(1);
  });

  it("does not cache a failed chat execution under the requestId", async () => {
    let resolveIntentCalls = 0;
    let handleChatMessageCalls = 0;
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: makeChatIdempotencyStore(),
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => {
        handleChatMessageCalls += 1;
        if (handleChatMessageCalls === 1) {
          throw new Error("chat exploded");
        }
        return { message: "推荐《认知心理学》,很适合入门。", agent: "reference", intent: { tool: "search", query: "认知心理学" } };
      },
      recordLLMLog: () => 14,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const failed = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-failure-001",
    });
    const retried = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-failure-001",
    });

    expect(failed.status).toBe(500);
    expect(failed.json).toEqual({
      error: { code: "INTERNAL_ERROR", message: "请求处理失败。" },
    });
    expect(retried.status).toBe(200);
    expect(retried.json).toEqual({
      reply: {
        message: "推荐《认知心理学》,很适合入门。",
        agent: "reference",
        intent: { tool: "search", query: "认知心理学" },
        logId: 14,
      },
    });
    expect(resolveIntentCalls).toBe(2);
    expect(handleChatMessageCalls).toBe(2);
  });

  it("returns the same INTERNAL_ERROR response to concurrent followers when the owner execution fails", async () => {
    let resolveIntentCalls = 0;
    let handleChatMessageCalls = 0;
    const started = deferred<void>();
    const release = deferred<void>();
    const followerLookedUp = deferred<void>();
    const chatIdempotency = makeChatIdempotencyStore();
    let lookupCalls = 0;
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: {
        lookup(requestId, request) {
          lookupCalls += 1;
          if (lookupCalls === 2) {
            followerLookedUp.resolve();
          }
          return chatIdempotency.lookup(requestId, request);
        },
        store: chatIdempotency.store,
      },
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => {
        handleChatMessageCalls += 1;
        if (handleChatMessageCalls === 1) {
          started.resolve();
          await release.promise;
          throw new Error("chat exploded");
        }
        return { message: "推荐《认知心理学》,很适合入门。", agent: "reference", intent: { tool: "search", query: "认知心理学" } };
      },
      recordLLMLog: () => 15,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const owner = postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-follower-failure-001",
    });
    await started.promise;
    const follower = postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-follower-failure-001",
    });
    await followerLookedUp.promise;
    release.resolve();

    const [ownerResponse, followerResponse] = await Promise.all([owner, follower]);
    const retried = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "chat-follower-failure-001",
    });

    expect(ownerResponse.status).toBe(500);
    expect(ownerResponse.json).toEqual({
      error: { code: "INTERNAL_ERROR", message: "请求处理失败。" },
    });
    expect(followerResponse.status).toBe(500);
    expect(followerResponse.json).toEqual({
      error: { code: "INTERNAL_ERROR", message: "请求处理失败。" },
    });
    expect(retried.status).toBe(200);
    expect(retried.json).toEqual({
      reply: {
        message: "推荐《认知心理学》,很适合入门。",
        agent: "reference",
        intent: { tool: "search", query: "认知心理学" },
        logId: 15,
      },
    });
    expect(resolveIntentCalls).toBe(2);
    expect(handleChatMessageCalls).toBe(2);
  });

  it("rejects an empty requestId before chat execution", async () => {
    let resolveIntentCalls = 0;
    let handleChatMessageCalls = 0;
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: makeChatIdempotencyStore(),
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => {
        handleChatMessageCalls += 1;
        return { message: "should not run", agent: "reference", intent: { tool: "search", query: "认知心理学" } };
      },
      recordLLMLog: () => 9,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const response = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "",
    });

    expect(response.status).toBe(400);
    expect(response.json).toEqual({
      error: {
        code: "INVALID_REQUEST",
        message: "requestId 必须是 1-128 位 ASCII 标识符。",
      },
    });
    expect(resolveIntentCalls).toBe(0);
    expect(handleChatMessageCalls).toBe(0);
  });

  it("rejects a too-long requestId before chat execution", async () => {
    let resolveIntentCalls = 0;
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: makeChatIdempotencyStore(),
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => ({ message: "should not run", agent: "reference", intent: { tool: "search", query: "认知心理学" } }),
      recordLLMLog: () => 10,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const response = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "a".repeat(129),
    });

    expect(response.status).toBe(400);
    expect(response.json).toEqual({
      error: {
        code: "INVALID_REQUEST",
        message: "requestId 必须是 1-128 位 ASCII 标识符。",
      },
    });
    expect(resolveIntentCalls).toBe(0);
  });

  it("rejects a non-ASCII requestId before chat execution", async () => {
    let resolveIntentCalls = 0;
    const app = createApp({
      disableAccessLog: true,
      chatIdempotency: makeChatIdempotencyStore(),
      listBooks: () => [],
      llm: {
        configured: false,
        interactions: [],
        decide: async () => null,
        reply: async () => null,
      },
      multica: {
        handles: () => false,
        chat: async () => {
          throw new Error("multica should not run in this test");
        },
      },
      resolveIntent: async () => {
        resolveIntentCalls += 1;
        return { tool: "search", query: "认知心理学" };
      },
      handleChatMessage: async () => ({ message: "should not run", agent: "reference", intent: { tool: "search", query: "认知心理学" } }),
      recordLLMLog: () => 11,
    });

    const { server, baseUrl } = await listen(app);
    servers.add(server);

    const response = await postJson(baseUrl, "/api/chat", {
      message: "推荐一本认知心理学的书",
      requestId: "聊天-001",
    });

    expect(response.status).toBe(400);
    expect(response.json).toEqual({
      error: {
        code: "INVALID_REQUEST",
        message: "requestId 必须是 1-128 位 ASCII 标识符。",
      },
    });
    expect(resolveIntentCalls).toBe(0);
  });
});
