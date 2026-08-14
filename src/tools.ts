import { keywordSearcher, type SearchableBook, type SearchResult } from "./search.js";
import type { Book, ToolResult } from "./db.js";

/**
 * Tool surface exposed over HTTP so an external agent (Paperclip) can drive the
 * same business logic the in-process chat pipeline uses (ADR-0001).
 *
 * Input arrives as untrusted JSON from the network, so every field is validated
 * here rather than at the Express layer.
 */
export type ToolName = "search" | "borrow" | "return" | "add";

export interface ToolDeps {
  listBooks: () => Book[] | SearchableBook[];
  borrowBook: (id: number) => ToolResult;
  returnBook: (id: number) => ToolResult;
  addBook: (input: { title: string; author: string; description: string; requestId?: string }) => ToolResult;
}

export interface ToolOutcome {
  ok: boolean;
  message: string;
  changed?: boolean;
  bookId?: number;
  books?: SearchResult[];
}

const TOOL_NAMES: ToolName[] = ["search", "borrow", "return", "add"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Titles arrive with or without Chinese book brackets; strip them before matching. */
function stripBrackets(raw: string): string {
  return raw.replace(/[《》"「」『』]/g, "").trim();
}

function matchByTitle(target: string, books: (Book | SearchableBook)[]): number | undefined {
  const exact = books.find((b) => b.title === target);
  if (exact) return exact.id;
  const partial = books.find((b) => b.title.includes(target) || target.includes(b.title));
  return partial?.id;
}

function toSearchable(books: (Book | SearchableBook)[]): SearchableBook[] {
  return books.map((b) => ({
    id: b.id,
    title: b.title,
    author: b.author,
    description: b.description,
    tags: b.tags,
    state: b.state,
  }));
}

function runSearch(query: string, deps: ToolDeps): ToolOutcome {
  if (!query.trim()) {
    return { ok: false, message: "想找什么主题的书呢?请给一个关键词。" };
  }
  const hits = keywordSearcher.search(query, toSearchable(deps.listBooks()));
  if (hits.length === 0) {
    return { ok: false, message: `没有找到和「${query}」相关的书。`, books: [] };
  }
  const list = hits
    .map((h, i) => `${i + 1}.《${h.title}》${h.author}(${h.state === "borrowed" ? "已借出" : "在馆"})`)
    .join("\n");
  return { ok: true, message: `找到 ${hits.length} 本相关书籍:\n${list}`, books: hits };
}

function runLend(tool: "borrow" | "return", query: string, deps: ToolDeps): ToolOutcome {
  const target = stripBrackets(query);
  if (!target) {
    return { ok: false, message: `想${tool === "borrow" ? "借" : "还"}哪本书?请给出书名。` };
  }
  const id = matchByTitle(target, deps.listBooks());
  if (id === undefined) {
    return { ok: false, message: `书架上没有找到「${target}」这本书。` };
  }
  const result = tool === "borrow" ? deps.borrowBook(id) : deps.returnBook(id);
  return { ok: result.ok, message: result.message, changed: result.changed, bookId: result.bookId };
}

function runAdd(body: Record<string, unknown>, deps: ToolDeps): ToolOutcome {
  const title = stripBrackets(asString(body.title));
  const author = asString(body.author).trim();
  const description = asString(body.description).trim();
  const requestId = asString(body.requestId);
  if (!title) return { ok: false, message: "加书需要书名。" };
  const missing = [!author && "作者", !description && "简介"].filter(Boolean);
  if (missing.length > 0) {
    return { ok: false, message: `《${title}》还缺${missing.join("和")},补全后再加一次。` };
  }
  const result = deps.addBook({ title, author, description, requestId: requestId || undefined });
  return { ok: result.ok, message: result.message, changed: result.changed, bookId: result.bookId };
}

/**
 * Dispatch one tool call. `raw` is untrusted (arrives as an HTTP JSON body), so
 * an invalid shape yields a failed outcome instead of throwing.
 */
export function runTool(raw: unknown, deps: ToolDeps): ToolOutcome {
  const body = asRecord(raw);
  if (!body) {
    return { ok: false, message: "请求体必须是一个 JSON 对象。" };
  }
  const tool = asString(body.tool) as ToolName;
  if (!TOOL_NAMES.includes(tool)) {
    return { ok: false, message: `不支持的工具:${asString(body.tool) || "(缺失)"}。` };
  }
  if (body.query !== undefined && typeof body.query !== "string") {
    return { ok: false, message: "query 必须是字符串。" };
  }
  const query = asString(body.query);
  switch (tool) {
    case "search":
      return runSearch(query, deps);
    case "borrow":
    case "return":
      return runLend(tool, query, deps);
    case "add":
      return runAdd(body, deps);
  }
}
