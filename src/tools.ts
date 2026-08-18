import { keywordSearcher, type SearchableBook, type SearchResult } from "./search.js";
import { TOOL_ERROR_CODES, type Book, type ToolResult } from "./db.js";
import { isValidRequestId, REQUEST_ID_VALIDATION_MESSAGE } from "./request-id.js";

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
  borrowBook: (id: number, requestId?: string) => ToolResult;
  returnBook: (id: number, requestId?: string) => ToolResult;
  addBook: (input: { title: string; author: string; description: string; requestId?: string }) => ToolResult;
  idempotency?: ToolIdempotencyStore;
}

export type IdempotencyLookup =
  | { kind: "miss" }
  | { kind: "conflict"; message: string }
  | { kind: "replay"; result: ToolOutcome };

export interface ToolIdempotencyStore {
  lookup(tool: ToolName, requestId: string, request: unknown): IdempotencyLookup;
  store(tool: ToolName, requestId: string, request: unknown, result: ToolOutcome): void;
}

export interface ToolOutcome {
  ok: boolean;
  message: string;
  code?: string;
  replayed?: boolean;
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

function matchByTitle(
  target: string,
  books: (Book | SearchableBook)[],
  exactTitle: boolean
): number | undefined {
  const exact = books.find((b) => b.title === target);
  if (exact) return exact.id;
  if (exactTitle) return undefined;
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
    return { ok: false, code: TOOL_ERROR_CODES.VALIDATION_ERROR, message: "想找什么主题的书呢?请给一个关键词。" };
  }
  const hits = keywordSearcher.search(query, toSearchable(deps.listBooks()));
  if (hits.length === 0) {
    return { ok: false, code: TOOL_ERROR_CODES.NO_RESULTS, message: `没有找到和「${query}」相关的书。`, books: [] };
  }
  const list = hits
    .map((h, i) => `${i + 1}.《${h.title}》${h.author}(${h.state === "borrowed" ? "已借出" : "在馆"})`)
    .join("\n");
  return { ok: true, message: `找到 ${hits.length} 本相关书籍:\n${list}`, books: hits };
}

function normalizeOutcome(tool: Exclude<ToolName, "search">, outcome: ToolResult): ToolOutcome {
  if (outcome.ok) {
    return {
      ok: true,
      message: outcome.message,
      replayed: outcome.replayed,
      changed: outcome.changed,
      bookId: outcome.bookId,
      code: outcome.code,
    };
  }
  const code = outcome.code ?? (tool === "add" ? TOOL_ERROR_CODES.VALIDATION_ERROR : TOOL_ERROR_CODES.BOOK_UNAVAILABLE);
  return {
    ok: false,
    code,
    message: outcome.message,
    replayed: outcome.replayed,
    changed: outcome.changed,
    bookId: outcome.bookId,
  };
}

function runMutationWithIdempotency(
  tool: Exclude<ToolName, "search">,
  requestId: string | undefined,
  request: unknown,
  deps: ToolDeps,
  execute: () => ToolOutcome
): ToolOutcome {
  if (!requestId || !deps.idempotency) {
    return execute();
  }

  const state = deps.idempotency.lookup(tool, requestId, request);
  if (state.kind === "conflict") {
    return { ok: false, code: TOOL_ERROR_CODES.REQUEST_ID_CONFLICT, message: state.message };
  }
  if (state.kind === "replay") {
    return { ...state.result, replayed: true };
  }

  const result = execute();
  deps.idempotency.store(tool, requestId, request, result);
  return result;
}

function runLend(tool: "borrow" | "return", body: Record<string, unknown>, deps: ToolDeps): ToolOutcome {
  const query = asString(body.query);
  const target = stripBrackets(query);
  const exactTitle = body.exactTitle === true;
  const requestId = asString(body.requestId) || undefined;
  if (!target) {
    return { ok: false, code: TOOL_ERROR_CODES.VALIDATION_ERROR, message: `想${tool === "borrow" ? "借" : "还"}哪本书?请给出书名。` };
  }
  return runMutationWithIdempotency(
    tool,
    requestId,
    { tool, query: target, exactTitle },
    deps,
    () => {
      const id = matchByTitle(target, deps.listBooks(), exactTitle);
      if (id === undefined) {
        return { ok: false, code: TOOL_ERROR_CODES.BOOK_NOT_FOUND, message: `书架上没有找到「${target}」这本书。` };
      }
      const result = tool === "borrow" ? deps.borrowBook(id, requestId) : deps.returnBook(id, requestId);
      return normalizeOutcome(tool, result);
    }
  );
}

function runAdd(body: Record<string, unknown>, deps: ToolDeps): ToolOutcome {
  const title = stripBrackets(asString(body.title));
  const author = asString(body.author).trim();
  const description = asString(body.description).trim();
  const requestId = asString(body.requestId);
  if (!title) return { ok: false, code: TOOL_ERROR_CODES.VALIDATION_ERROR, message: "加书需要书名。" };
  const missing = [!author && "作者", !description && "简介"].filter(Boolean);
  if (missing.length > 0) {
    return { ok: false, code: TOOL_ERROR_CODES.VALIDATION_ERROR, message: `《${title}》还缺${missing.join("和")},补全后再加一次。` };
  }
  return runMutationWithIdempotency(
    "add",
    requestId || undefined,
    { tool: "add", title, author, description },
    deps,
    () => {
      const result = deps.addBook({ title, author, description, requestId: requestId || undefined });
      return normalizeOutcome("add", result);
    }
  );
}

/**
 * Dispatch one tool call. `raw` is untrusted (arrives as an HTTP JSON body), so
 * an invalid shape yields a failed outcome instead of throwing.
 */
export function runTool(raw: unknown, deps: ToolDeps): ToolOutcome {
  const body = asRecord(raw);
  if (!body) {
    return { ok: false, code: TOOL_ERROR_CODES.INVALID_REQUEST, message: "请求体必须是一个 JSON 对象。" };
  }
  const tool = asString(body.tool) as ToolName;
  if (!TOOL_NAMES.includes(tool)) {
    return { ok: false, code: TOOL_ERROR_CODES.INVALID_REQUEST, message: `不支持的工具:${asString(body.tool) || "(缺失)"}。` };
  }
  if (body.query !== undefined && typeof body.query !== "string") {
    return { ok: false, code: TOOL_ERROR_CODES.INVALID_REQUEST, message: "query 必须是字符串。" };
  }
  if (body.exactTitle !== undefined && typeof body.exactTitle !== "boolean") {
    return { ok: false, code: TOOL_ERROR_CODES.INVALID_REQUEST, message: "exactTitle 必须是布尔值。" };
  }
  if (body.requestId !== undefined && typeof body.requestId !== "string") {
    return { ok: false, code: TOOL_ERROR_CODES.INVALID_REQUEST, message: "requestId 必须是字符串。" };
  }
  if (typeof body.requestId === "string" && !isValidRequestId(body.requestId)) {
    return { ok: false, code: TOOL_ERROR_CODES.INVALID_REQUEST, message: REQUEST_ID_VALIDATION_MESSAGE };
  }
  const query = asString(body.query);
  switch (tool) {
    case "search":
      return runSearch(query, deps);
    case "borrow":
    case "return":
      return runLend(tool, body, deps);
    case "add":
      return runAdd(body, deps);
  }
}
