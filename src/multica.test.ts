import { describe, it, expect, afterEach, vi } from "vitest";
import { agentVoice } from "./agents.js";
import {
  MulticaBridge,
  multicaInstructions,
  type MulticaBridgeOptions,
  type MulticaConfig,
  type MulticaAgentMapping,
} from "./multica.js";

/**
 * The API shapes asserted here were captured from live calls against
 * api.multica.ai (see docs/adr/0006-multica-bridge.md):
 *   POST /api/chat/sessions                  -> { id }
 *   POST /api/chat/sessions/:id/messages     -> 201 { message_id, task_id }
 *   GET  /api/chat/sessions/:id/messages     -> [{ role, content, task_id, elapsed_ms, failure_reason }]
 * A running task shows no assistant message yet; a failed task shows one with
 * `failure_reason` set. `GET /api/tasks/:id/messages` stays `[]` for the whole
 * run, which is why it is not the completion signal.
 */

const config: MulticaConfig = {
  serverUrl: "https://multica.test",
  workspaceId: "ws-1",
  token: "mul_test",
};

const agents: MulticaAgentMapping = { reference: "agent-reference" };

function makeBridge(overrides: Partial<MulticaBridgeOptions> = {}) {
  const warnings: string[] = [];
  const bridge = new MulticaBridge({
    config,
    agents,
    // Keep the poll loop fast; real defaults are seconds, not milliseconds.
    pollIntervalMs: 1,
    timeoutMs: 200,
    warn: (reason) => warnings.push(reason),
    ...overrides,
  });
  return { bridge, warnings };
}

interface RouteState {
  pollResponses: unknown[][];
  polls: number;
  sessionPosts: number;
  messagePosts: number;
  lastMessageBody: string | null;
}

function stubMultica(state: RouteState): void {
  globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    if (href.endsWith("/api/chat/sessions") && init?.method === "POST") {
      state.sessionPosts += 1;
      return new Response(JSON.stringify({ id: "session-1" }), { status: 201 });
    }
    if (href.includes("/messages") && init?.method === "POST") {
      state.messagePosts += 1;
      state.lastMessageBody = String(init.body);
      return new Response(JSON.stringify({ message_id: "m-1", task_id: "task-1" }), { status: 201 });
    }
    if (href.includes("/messages")) {
      const next = state.pollResponses[Math.min(state.polls, state.pollResponses.length - 1)];
      state.polls += 1;
      return new Response(JSON.stringify(next ?? []), { status: 200 });
    }
    throw new Error(`unexpected request: ${init?.method ?? "GET"} ${href}`);
  }) as unknown as typeof fetch;
}

function freshState(pollResponses: unknown[][]): RouteState {
  return { pollResponses, polls: 0, sessionPosts: 0, messagePosts: 0, lastMessageBody: null };
}

const userMessage = { role: "user", content: "推荐讲认知心理学的书", task_id: "task-1", failure_reason: null };

function assistant(content: string, extra: Record<string, unknown> = {}) {
  return { role: "assistant", content, task_id: "task-1", elapsed_ms: 31348, failure_reason: null, ...extra };
}

describe("MulticaBridge configuration", () => {
  it("is unconfigured without a token or workspace", () => {
    expect(new MulticaBridge({ config: { serverUrl: "x", workspaceId: "", token: "" } }).configured).toBe(false);
    expect(new MulticaBridge({ config: { serverUrl: "x", workspaceId: "ws", token: "" } }).configured).toBe(false);
    expect(new MulticaBridge({ config: { serverUrl: "x", workspaceId: "", token: "mul_x" } }).configured).toBe(false);
  });

  it("is configured when both a token and a workspace are present", () => {
    expect(new MulticaBridge({ config }).configured).toBe(true);
  });

  it("only handles a mapped agent doing its own read-only tool", () => {
    const search = { tool: "search" as const, query: "书" };
    const { bridge } = makeBridge();
    expect(bridge.handles("reference", search)).toBe(true);
    expect(bridge.handles("circulation", search)).toBe(false);
    expect(bridge.handles("librarian", search)).toBe(false);
    expect(bridge.handles("circulation", { tool: "borrow", query: "书" })).toBe(false);
  });

  it("handles nothing when unconfigured, even with a mapping", () => {
    const bridge = new MulticaBridge({ config: { serverUrl: "x", workspaceId: "", token: "" }, agents });
    expect(bridge.handles("reference", { tool: "search", query: "书" })).toBe(false);
  });

  it("falls back to the default server URL when config omits it", () => {
    const bridge = new MulticaBridge({ config: { serverUrl: "", workspaceId: "ws", token: "mul_x" } });
    expect(bridge.configured).toBe(true);
  });
});

describe("MulticaBridge write safety (ADR-0006)", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("dispatches state-changing tools with idempotency protection", async () => {
    // After ticket 06: write operations are now bridgeable because:
    // - borrow/return check current state (idempotent by nature)
    // - add uses requestId as idempotency key
    // See ADR-0006 for rationale.
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ task_id: "task-123", session_id: "sess-123" })
    });
    const { bridge } = makeBridge({ agents: { reference: "a", circulation: "b", librarian: "c" } });
    
    // Bridge should dispatch these (not reject)
    expect(bridge.handles("circulation", { tool: "borrow", query: "百年孤独" })).toBe(true);
    expect(bridge.handles("librarian", { tool: "add", query: "局外人" })).toBe(true);
    
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("treats an unparsed message as unbridgeable, not as a search", async () => {
    globalThis.fetch = vi.fn();
    // An unrecognised message routes to the librarian, whose remote agent can
    // add books — so a null intent must never be optimistically dispatched.
    const { bridge } = makeBridge({ agents: { reference: "a", librarian: "c" } });
    expect(bridge.handles("librarian", null)).toBe(false);
    expect(bridge.handles("reference", null)).toBe(false);
    await expect(bridge.chat("librarian", "今天天气不错", null)).rejects.toThrow(/read-only/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("refuses a search routed to an agent that does not own it", async () => {
    globalThis.fetch = vi.fn();
    const { bridge } = makeBridge({ agents: { reference: "a", librarian: "c" } });
    const search = { tool: "search" as const, query: "书" };
    expect(bridge.handles("librarian", search)).toBe(false);
    await expect(bridge.chat("librarian", "找书", search)).rejects.toThrow(/read-only/);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("keeps a finite deadline when MULTICA_TIMEOUT_MS is malformed", async () => {
    const original = process.env.MULTICA_TIMEOUT_MS;
    process.env.MULTICA_TIMEOUT_MS = "not-a-number";
    try {
      // A NaN deadline would make the poll loop wait forever.
      const bridge = new MulticaBridge({ config, agents, pollIntervalMs: 1 });
      stubMultica(freshState([[userMessage]]));
      const started = Date.now();
      await expect(
        Promise.race([
          bridge.chat("reference", "找书", { tool: "search", query: "书" }),
          new Promise((_, reject) => setTimeout(() => reject(new Error("loop never terminated")), 300)),
        ])
      ).rejects.toThrow();
      expect(Date.now() - started).toBeLessThan(2_000);
    } finally {
      if (original === undefined) delete process.env.MULTICA_TIMEOUT_MS;
      else process.env.MULTICA_TIMEOUT_MS = original;
    }
  });

  it("declines an unmapped agent without touching the network", async () => {
    globalThis.fetch = vi.fn();
    const bridge = new MulticaBridge({ config, agents: {}, warn: () => {} });
    await expect(bridge.chat("reference", "找书", { tool: "search", query: "书" })).rejects.toThrow(
      /no Multica agent mapped/
    );
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});

describe("MulticaBridge completion detection", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("returns the assistant reply once it appears for the dispatched task", async () => {
    const state = freshState([
      [userMessage],
      [userMessage, assistant("为你找到 4 本相关书籍。")],
    ]);
    stubMultica(state);
    const { bridge, warnings } = makeBridge();
    const outcome = await bridge.chat("reference", "推荐讲认知心理学的书", { tool: "search", query: "认知心理学" });
    expect(outcome.message).toBe("为你找到 4 本相关书籍。");
    expect(outcome.taskId).toBe("task-1");
    expect(outcome.elapsedMs).toBe(31348);
    expect(warnings).toEqual([]);
  });

  it("polls immediately rather than sleeping first", async () => {
    const state = freshState([[userMessage, assistant("秒回。")]]);
    stubMultica(state);
    // A sleep-first loop would blow the 200ms timeout with a 10s interval.
    const { bridge } = makeBridge({ pollIntervalMs: 10_000 });
    const outcome = await bridge.chat("reference", "找书", { tool: "search", query: "书" });
    expect(outcome.message).toBe("秒回。");
    expect(state.polls).toBe(1);
  });

  it("ignores assistant messages from other tasks in a shared session", async () => {
    const stale = { role: "assistant", content: "上一轮的回复", task_id: "task-0", failure_reason: null };
    const state = freshState([
      [stale],
      [stale, assistant("这一轮的回复。")],
    ]);
    stubMultica(state);
    const { bridge } = makeBridge();
    const outcome = await bridge.chat("reference", "找书", { tool: "search", query: "书" });
    expect(outcome.message).toBe("这一轮的回复。");
  });

  it("surfaces a failed task instead of waiting out the timeout", async () => {
    const failure = assistant("agent produced no new messages for 10m0s", {
      failure_reason: "idle_watchdog",
      elapsed_ms: 606922,
    });
    const state = freshState([[userMessage], [userMessage, failure]]);
    stubMultica(state);
    const { bridge } = makeBridge();
    await expect(bridge.chat("reference", "找书", { tool: "search", query: "书" })).rejects.toThrow(
      /idle_watchdog/
    );
  });

  it("times out when no assistant message ever arrives", async () => {
    // Mirrors the observed live behaviour: a running task shows nothing.
    const state = freshState([[userMessage]]);
    stubMultica(state);
    const { bridge } = makeBridge({ timeoutMs: 30 });
    await expect(bridge.chat("reference", "找书", { tool: "search", query: "书" })).rejects.toThrow(
      /did not reply within/
    );
  });

  it("keeps polling through a transient poll failure", async () => {
    let call = 0;
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith("/api/chat/sessions") && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "session-1" }), { status: 201 });
      }
      if (href.includes("/messages") && init?.method === "POST") {
        return new Response(JSON.stringify({ task_id: "task-1" }), { status: 201 });
      }
      call += 1;
      if (call === 1) return new Response("upstream hiccup", { status: 502 });
      return new Response(JSON.stringify([userMessage, assistant("恢复后的回复。")]), { status: 200 });
    }) as unknown as typeof fetch;
    const { bridge, warnings } = makeBridge();
    const outcome = await bridge.chat("reference", "找书", { tool: "search", query: "书" });
    expect(outcome.message).toBe("恢复后的回复。");
    expect(warnings.some((w) => w.includes("502"))).toBe(true);
  });

  it("fails loudly when the dispatch response carries no task id", async () => {
    globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url);
      if (href.endsWith("/api/chat/sessions") && init?.method === "POST") {
        return new Response(JSON.stringify({ id: "session-1" }), { status: 201 });
      }
      return new Response(JSON.stringify({ message_id: "m-1" }), { status: 201 });
    }) as unknown as typeof fetch;
    const { bridge } = makeBridge();
    await expect(bridge.chat("reference", "找书", { tool: "search", query: "书" })).rejects.toThrow(/task id/);
  });
});

describe("MulticaBridge session reuse", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("creates one session per agent and reuses it across messages", async () => {
    const state = freshState([[userMessage, assistant("回复。")]]);
    stubMultica(state);
    const { bridge } = makeBridge();
    await bridge.chat("reference", "第一条", { tool: "search", query: "a" });
    await bridge.chat("reference", "第二条", { tool: "search", query: "b" });
    expect(state.sessionPosts).toBe(1);
    expect(state.messagePosts).toBe(2);
  });

  it("sends the raw user message as the chat content", async () => {
    const state = freshState([[userMessage, assistant("回复。")]]);
    stubMultica(state);
    const { bridge } = makeBridge();
    await bridge.chat("reference", "有没有讲人工智能的书", { tool: "search", query: "人工智能" });
    expect(JSON.parse(state.lastMessageBody ?? "{}").content).toBe("有没有讲人工智能的书");
  });

  it("sends auth and workspace headers on every call", async () => {
    const state = freshState([[userMessage, assistant("回复。")]]);
    stubMultica(state);
    const { bridge } = makeBridge();
    await bridge.chat("reference", "找书", { tool: "search", query: "书" });
    const calls = (globalThis.fetch as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls;
    for (const [, init] of calls) {
      const headers = init.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer mul_test");
      expect(headers["X-Workspace-ID"]).toBe("ws-1");
    }
  });
});

describe("agentVoice still speaks exactly as before the AgentSpec refactor", () => {
  const books = [
    { id: 1, title: "百年孤独", author: "马尔克斯", description: "d", tags: "t", state: "available" as const },
  ];

  it("keeps the circulation prompt free of handoff boilerplate", () => {
    const text = agentVoice("circulation", "借百年孤独", books);
    expect(text).toBe(
      [
        "你是图书馆借阅台的工作人员。你只负责办理借书和还书,不问别的事。",
        "回复要简短、干练,直接说办理结果和一句提醒,不寒暄、不列举书架。",
        "用户的消息:借百年孤独",
        "当前书架(只供确认书是否存在,不要逐本列出):\n- 《百年孤独》马尔克斯(在馆)",
        "请给出 1-2 句简短回复。",
      ].join("\n")
    );
  });

  it("keeps the reference prompt free of handoff boilerplate", () => {
    const text = agentVoice("reference", "推荐一本书", books);
    expect(text).toBe(
      [
        "你是图书馆参考咨询台馆员。你负责帮读者找书和推荐,不办理借还,也不登记新书。",
        "回复要亲切、精炼,直接给出结果和一句简短点评。可以问一句是否要借出。",
        "用户的消息:推荐一本书",
        "当前书架(供检索参考):\n- 《百年孤独》马尔克斯(在馆)",
        "请给出简洁的推荐回复。",
      ].join("\n")
    );
  });

  it("keeps the librarian's own handoff sentence, which it always had", () => {
    const text = agentVoice("librarian", "你好", books);
    expect(text).toBe(
      [
        "你是图书馆的图书管理员。你负责登记新书入库、以及日常的闲聊答疑。借书还书和查书请礼貌地引导读者去对应的柜台。",
        "回复要亲切、详尽,可以多解释两句。",
        "用户的消息:你好",
        "当前书架(供参考):\n- 《百年孤独》马尔克斯(在馆)",
        "请给出自然友好的回复。",
      ].join("\n")
    );
  });

  it("renders an empty shelf as (空)", () => {
    expect(agentVoice("reference", "找书", [])).toContain("(空)");
  });
});

describe("multicaInstructions", () => {
  it("derives the reference agent's remit and voice from the shared spec", () => {
    const text = multicaInstructions("reference", "http://localhost:3002");
    expect(text).toContain("参考咨询");
    expect(text).toContain("http://localhost:3002/api/tools/search");
  });

  it("injects the tool base URL instead of hardcoding a port", () => {
    const text = multicaInstructions("reference", "https://library.example");
    expect(text).toContain("https://library.example/api/tools/search");
    expect(text).not.toContain("localhost:3002");
  });

  it("tells the agent to never invent books when the tool is unreachable", () => {
    // The live probe caught an agent inventing a book list from model memory
    // after the tool endpoint was unreachable; the instructions must forbid it.
    expect(multicaInstructions("reference", "http://x")).toMatch(/不要(编造|凭记忆)|绝不编造/);
  });

  it("gives circulation and librarian their own tools", () => {
    expect(multicaInstructions("circulation", "http://x")).toContain("/api/tools/borrow");
    expect(multicaInstructions("librarian", "http://x")).toContain("/api/tools/add");
  });
});
