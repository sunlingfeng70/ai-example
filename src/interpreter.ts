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

/**
 * Availability questions ("可以借吗"、"还有吗"、"在馆吗") ask whether a
 * book can be borrowed — they are queries, not commands. They must be
 * recognized before the borrow/return branches, otherwise the 借/还 marker
 * inside the question would execute a state change the user never asked for.
 */
const AVAILABILITY_QUESTION = /(?:可以|能|能不能|可不可以)借|还有|在馆|可借|能借|借不/;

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

function firstMarkerAt(text: string, markers: string[]): { marker: string; index: number } | null {
  let best: { marker: string; index: number } | null = null;
  for (const m of markers) {
    const i = text.indexOf(m);
    if (i >= 0 && (best === null || i < best.index)) best = { marker: m, index: i };
  }
  return best;
}

export interface FindThenLend {
  find: string;
  lend: "borrow" | "return";
}

export function detectFindThenLend(raw: string): FindThenLend | null {
  const text = raw.trim();
  const find = firstMarkerAt(text, SEARCH_MARKERS);
  const lend = firstMarkerAt(text, [...BORROW_MARKERS, ...RETURN_MARKERS]);
  if (!find || !lend || lend.index <= find.index + 1) return null;
  return {
    find: text.slice(find.index + find.marker.length, lend.index).trim(),
    lend: RETURN_MARKERS.some((m) => m === lend.marker) ? "return" : "borrow",
  };
}

export function parseIntent(raw: string): Intent | null {
  const text = raw.trim();
  if (hasAny(text, ADD_MARKERS)) {
    return { tool: "add", query: stripAdd(text) };
  }
  if (AVAILABILITY_QUESTION.test(text)) {
    return { tool: "search", query: stripQuery(text, ["可以", "能", "能不能", "可不可以", "一下", "借", "还", "吗", "在馆", "还有", "有"]) };
  }
  if (hasAny(text, RETURN_MARKERS)) {
    return { tool: "return", query: stripBorrowReturn(text) };
  }
  if (hasAny(text, BORROW_MARKERS) && !hasAny(text, RETURN_MARKERS)) {
    return { tool: "borrow", query: stripBorrowReturn(text) };
  }
  if (hasAny(text, SEARCH_MARKERS)) {
    return { tool: "search", query: stripQuery(text, SEARCH_MARKERS) };
  }
  return null;
}