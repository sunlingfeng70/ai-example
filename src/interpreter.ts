export type ToolName = "borrow" | "return" | "search" | "add";

export interface Intent {
  tool: ToolName;
  query: string;
}

const BORROW_MARKERS = ["借", "借出", "借一下", "借阅", "拿走", "帮我借"];
const RETURN_MARKERS = ["还", "归还", "还书", "还掉", "退回"];
const ADD_MARKERS = ["加一本书", "加一本", "添加图书", "添加书", "入库", "新增"];
const SEARCH_MARKERS = [
  "推荐",
  "搜索",
  "找",
  "查找",
  "有没有",
  "有什么",
  "哪本",
  "讲",
];

function hasAny(text: string, markers: string[]): boolean {
  return markers.some((m) => text.includes(m));
}

/**
 * Search queries keep their topic inside the marker ("讲认知", "推荐…的"),
 * so we strip only the intent words, preserving the topic.
 */
function stripQuery(raw: string, markers: string[]): string {
  let out = raw;
  for (const m of markers) {
    out = out.split(m).join(" ");
  }
  return out.replace(/\s+/g, " ").trim();
}

function stripAdd(raw: string): string {
  let out = raw;
  for (const m of ADD_MARKERS) {
    out = out.split(m).join(" ");
  }
  return out.replace(/[\s,，]+/g, " ").trim();
}

function stripBorrowReturn(raw: string): string {
  return raw
    .replace(/[借阅归还掉退走帮我一下]/g, " ")
    .replace(/[《》"「」『』]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseIntent(raw: string): Intent | null {
  const text = raw.trim();
  if (hasAny(text, BORROW_MARKERS) && !hasAny(text, RETURN_MARKERS)) {
    return { tool: "borrow", query: stripBorrowReturn(text) };
  }
  if (hasAny(text, RETURN_MARKERS)) {
    return { tool: "return", query: stripBorrowReturn(text) };
  }
  if (hasAny(text, ADD_MARKERS)) {
    return { tool: "add", query: stripAdd(text) };
  }
  if (hasAny(text, SEARCH_MARKERS)) {
    return { tool: "search", query: stripQuery(text, SEARCH_MARKERS) };
  }
  return null;
}