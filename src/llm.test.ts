import { describe, it, expect, afterEach, vi } from "vitest";
import { OpenAICompatibleProvider } from "./llm.js";

describe("LLM decision parsing", () => {
  it("parses a plain JSON line", async () => {
    const { parseDecision } = await import("./llm.js");
    expect(parseDecision('{"tool":"borrow","query":"百年孤独"}')).toEqual({
      tool: "borrow",
      query: "百年孤独",
    });
  });

  it("strips markdown code fences before parsing", async () => {
    const { parseDecision } = await import("./llm.js");
    const fenced = '```json\n{"tool":"search","query":"科幻"}\n```';
    expect(parseDecision(fenced)).toEqual({ tool: "search", query: "科幻" });
  });

  it("extracts a JSON object from surrounding prose", async () => {
    const { parseDecision } = await import("./llm.js");
    const prose = '好的,我来处理: {"tool":"add","query":"《克拉拉与太阳》"} 就这样。';
    expect(parseDecision(prose)).toEqual({ tool: "add", query: "《克拉拉与太阳》" });
  });

  it("returns null when no valid decision is present", async () => {
    const { parseDecision } = await import("./llm.js");
    expect(parseDecision("抱歉,我无法解析")).toBeNull();
    expect(parseDecision('{"tool":"borrow"}')).toBeNull();
  });
});

function makeProvider() {
  const warnings: string[] = [];
  const provider = new OpenAICompatibleProvider(
    { apiKey: "test-key", baseUrl: "https://example.test/v1", model: "test-model" },
    (reason) => warnings.push(reason)
  );
  return { provider, warnings };
}

describe("OpenAICompatibleProvider fallback visibility", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("stays silent and skips the call when no key is configured", async () => {
    const warnings: string[] = [];
    const provider = new OpenAICompatibleProvider({ baseUrl: "x", model: "y" }, (r) => warnings.push(r));
    expect(provider.configured).toBe(false);
    expect(await provider.decide("借书")).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("warns and falls back on a non-OK HTTP status", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(async () => new Response('{"error":"Model not found"}', { status: 404 }));
    expect(await provider.decide("借书")).toBeNull();
    expect(warnings[0]).toContain("HTTP 404");
    expect(warnings[0]).toContain("Model not found");
  });

  it("warns and falls back when the request throws", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(async () => {
      throw Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
    });
    expect(await provider.decide("借书")).toBeNull();
    expect(warnings[0]).toContain("UND_ERR_CONNECT_TIMEOUT");
  });

  it("warns and falls back when the reply has no parseable decision", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ choices: [{ message: { content: "我不确定该做什么" } }] }), {
          status: 200,
        })
    );
    expect(await provider.decide("借书")).toBeNull();
    expect(warnings[0]).toContain("could not parse");
  });

  it("returns the decision without warning on success", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{"tool":"borrow","query":"百年孤独"}' } }] }),
          { status: 200 }
        )
    );
    expect(await provider.decide("借百年孤独")).toEqual({ tool: "borrow", query: "百年孤独" });
    expect(warnings).toEqual([]);
  });
});

describe("OpenAICompatibleProvider reply generation", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const input = {
    message: "有一本讲认知心理学的书吗",
    intent: { tool: "search" as const, query: "认知心理学" },
    result: { message: "为你找到 3 本相关书籍", changed: false },
    agent: "reference" as const,
    books: [
      { id: 1, title: "思考,快与慢", author: "丹尼尔·卡尼曼", description: "d", tags: "d", state: "available" as const },
    ],
  };

  it("returns the generated reply text on success", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: "当然有,书架上的《思考,快与慢》就很合适。" } }] }),
          { status: 200 }
        )
    );
    expect(await provider.reply(input)).toBe("当然有,书架上的《思考,快与慢》就很合适。");
    expect(warnings).toEqual([]);
  });

  it("returns null on a non-OK status", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(async () => new Response("error", { status: 500 }));
    expect(await provider.reply(input)).toBeNull();
    expect(warnings[0]).toContain("HTTP 500");
  });

  it("returns null when the model reply is empty or whitespace only", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }), { status: 200 })
    );
    expect(await provider.reply(input)).toBeNull();
    expect(warnings[0]).toContain("empty reply");
  });

  it("stays silent when no key is configured", async () => {
    const warnings: string[] = [];
    const provider = new OpenAICompatibleProvider({ baseUrl: "x", model: "y" }, (r) => warnings.push(r));
    expect(await provider.reply(input)).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("uses the circulation agent's voice for borrow/return", async () => {
    const { provider, warnings } = makeProvider();
    let sentBody: { messages: { role: string; content: string }[] } | undefined;
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "好,已帮你借出。" } }] }),
        { status: 200 }
      );
    });
    const circulationInput = { ...input, agent: "circulation" as const, intent: { tool: "borrow" as const, query: "百年孤独" } };
    await provider.reply(circulationInput);
    expect(warnings).toEqual([]);
    const system = sentBody?.messages.find((m) => m.role === "system")?.content ?? "";
    expect(system).toContain("借阅台");
    expect(system).not.toContain("参考咨询台");
  });

  it("uses the reference agent's voice for search", async () => {
    const { provider } = makeProvider();
    let sentBody: { messages: { role: string; content: string }[] } | undefined;
    globalThis.fetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      sentBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "有的。" } }] }),
        { status: 200 }
      );
    });
    await provider.reply(input);
    const system = sentBody?.messages.find((m) => m.role === "system")?.content ?? "";
    expect(system).toContain("参考咨询台");
    expect(system).not.toContain("借阅台");
  });
});

describe("OpenAICompatibleProvider interaction logging", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("records the decide round-trip with prompt, raw output, and phase", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: '{"tool":"borrow","query":"百年孤独"}' } }] }),
          { status: 200 }
        )
    );
    await provider.decide("借百年孤独");
    expect(warnings).toEqual([]);
    expect(provider.interactions).toHaveLength(1);
    const [interaction] = provider.interactions;
    expect(interaction.phase).toBe("decide");
    expect(interaction.provider).toBe("openai");
    expect(interaction.userMessage).toBe("借百年孤独");
    expect(interaction.systemPrompt).toContain("意图解析器");
    expect(interaction.rawOutput).toBe('{"tool":"borrow","query":"百年孤独"}');
    expect(interaction.ok).toBe(true);
    expect(interaction.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("records a failed round-trip as not ok with null raw output", async () => {
    const { provider, warnings } = makeProvider();
    globalThis.fetch = vi.fn(async () => new Response("error", { status: 500 }));
    expect(await provider.decide("借百年孤独")).toBeNull();
    expect(warnings[0]).toContain("HTTP 500");
    expect(provider.interactions).toHaveLength(1);
    expect(provider.interactions[0].ok).toBe(false);
    expect(provider.interactions[0].rawOutput).toBeNull();
  });

  it("collects decide and reply interactions in call order", async () => {
    const { provider } = makeProvider();
    globalThis.fetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ choices: [{ message: { content: "已借出。" } }] }),
          { status: 200 }
        )
    );
    await provider.decide("借百年孤独");
    await provider.reply({
      message: "借百年孤独",
      intent: { tool: "borrow", query: "百年孤独" },
      result: { message: "已借出。" },
      books: [],
      agent: "circulation",
    });
    expect(provider.interactions.map((i) => i.phase)).toEqual(["decide", "reply"]);
  });

  it("records nothing when no key is configured", async () => {
    const provider = new OpenAICompatibleProvider({ baseUrl: "x", model: "y" });
    expect(await provider.decide("借书")).toBeNull();
    expect(provider.interactions).toEqual([]);
  });
});