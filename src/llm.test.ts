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

describe("OpenAICompatibleProvider fallback visibility", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  function makeProvider() {
    const warnings: string[] = [];
    const provider = new OpenAICompatibleProvider(
      { apiKey: "test-key", baseUrl: "https://example.test/v1", model: "test-model" },
      (reason) => warnings.push(reason)
    );
    return { provider, warnings };
  }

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