import { describe, it, expect } from "vitest";
import { parseIntent } from "./interpreter.js";

describe("parseIntent", () => {
  it("parses borrow intent with quoted title", () => {
    expect(parseIntent("借《百年孤独》")).toEqual({
      tool: "borrow",
      query: "百年孤独",
    });
  });

  it("parses return intent", () => {
    expect(parseIntent("还活着")).toEqual({ tool: "return", query: "活着" });
  });

  it("parses search intent and keeps the topic", () => {
    expect(parseIntent("推荐讲认知心理学的书")).toEqual({
      tool: "search",
      query: "认知心理学的书",
    });
  });

  it("parses add-book intent and keeps the raw book fields", () => {
    const intent = parseIntent("加一本书《局外人》,作者加缪,简介是关于荒诞的");
    expect(intent?.tool).toBe("add");
    expect(intent?.query).toContain("局外人");
    expect(intent?.query).toContain("加缪");
  });

  it("returns null for unrecognized chat", () => {
    expect(parseIntent("你好呀")).toBeNull();
  });
});