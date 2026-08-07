export type ToolName = "borrow" | "return";

export interface Intent {
  tool: ToolName;
  query: string;
}

const BORROW_MARKERS = ["借", "借出", "借一下", "借阅", "拿走", "帮我借"];
const RETURN_MARKERS = ["还", "归还", "还书", "还掉", "退回"];

function hasAny(text: string, markers: string[]): boolean {
  return markers.some((m) => text.includes(m));
}

function stripMarkers(text: string): string {
  return text
    .replace(/[借阅归还掉退走帮我一下]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function parseIntent(raw: string): Intent | null {
  const text = raw.trim();
  if (hasAny(text, BORROW_MARKERS) && !hasAny(text, RETURN_MARKERS)) {
    return { tool: "borrow", query: stripMarkers(text) };
  }
  if (hasAny(text, RETURN_MARKERS)) {
    return { tool: "return", query: stripMarkers(text) };
  }
  return null;
}