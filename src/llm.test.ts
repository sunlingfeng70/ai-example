import { describe, it, expect } from "vitest";
import type { ILLMProvider } from "./llm.js";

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