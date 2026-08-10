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

  it("add intent is not hijacked by borrow/return words inside the book fields", () => {
    const cases: [string, string, string][] = [
      ["书名带借字", "加一本《借来的时光》,作者:李四,简介:成年回望", "借来的时光"],
      ["书名带还字", "加一本《还乡》,作者:王五,简介:乡愁", "还乡"],
      ["简介带借字", "加一本《无痕》,作者:赵六,简介:借力打力", "无痕"],
      ["作者带还字", "加一本《远山》,作者:还款人,简介:山景", "远山"],
    ];
    for (const [label, input, title] of cases) {
      const intent = parseIntent(input);
      expect(intent?.tool, `${label}: ${input}`).toBe("add");
      expect(intent?.query, `${label}: ${input}`).toContain(title);
    }
  });

  it("returns null for unrecognized chat", () => {
    expect(parseIntent("你好呀")).toBeNull();
  });
});