import { addBook, borrowBook, returnBook, type ToolResult } from "./db.js";
import { parseIntent, detectFindThenLend, type Intent } from "./interpreter.js";
import { keywordSearcher, type SearchableBook, type SearchResult } from "./search.js";
import { agentForTool, trimContext, trimToCirculationView, type AgentName } from "./agents.js";
import type { ILLMProvider } from "./llm.js";

export interface ChatReply {
  message: string;
  changed?: boolean;
  bookId?: number;
  /** The intent this message was routed to; populated for logging (ADR-0005). */
  intent?: Intent | null;
  /** The agent that handled it; populated for logging (ADR-0005). */
  agent?: AgentName;
  /** Ranked hits a search returned; populated for logging (ADR-0005). */
  books?: SearchResult[];
}

interface LendableBook {
  id: number;
  title: string;
  state: "available" | "borrowed";
}

export interface ChatDeps {
  addBook: (input: { title: string; author: string; description: string }) => ToolResult;
  borrowBook: (id: number) => ToolResult;
  returnBook: (id: number) => ToolResult;
}

const defaultDeps: ChatDeps = { addBook, borrowBook, returnBook };

function extractTitle(raw: string): string {
  const unquoted = raw.replace(/[《》"「」『』]/g, "").trim();
  return unquoted.replace(/^(这本书|本书|那本书|它)/, "").trim();
}

function matchBookId(target: string, books: LendableBook[]): number | undefined {
  if (!target) return undefined;
  const exact = books.find((b) => b.title === target);
  if (exact) return exact.id;
  const partial = books.find((b) => b.title.includes(target) || target.includes(b.title));
  return partial?.id;
}

function runLendTool(intent: Intent, books: SearchableBook[], deps: ChatDeps): ToolResult {
  const target = extractTitle(intent.query);
  if (!target) {
    const verb = intent.tool === "borrow" ? "借" : "还";
    return { ok: false, message: `想${verb}哪本书呢?请告诉我书名。` };
  }
  // Circulation only sees title + state; clarify instead of guessing from full context.
  const id = matchBookId(target, trimToCirculationView(books));
  if (id === undefined) {
    return { ok: false, message: `书架上没有找到「${target}」这本书。` };
  }
  return intent.tool === "borrow" ? deps.borrowBook(id) : deps.returnBook(id);
}

function runSearchTool(intent: Intent, books: SearchableBook[]): ToolResult & { books?: SearchResult[] } {
  const query = intent.query;
  if (!query) {
    return { ok: false, message: "想找什么主题的书呢?告诉我一个关键词,比如「认知」。" };
  }
  const hits = keywordSearcher.search(query, books);
  if (hits.length === 0) {
    return { ok: false, message: `没有找到和「${query}」相关的书。`, books: [] };
  }
  const list = hits
    .map((h, i) => `${i + 1}.《${h.title}》${h.author}(${h.state === "borrowed" ? "已借出" : "在馆"})`)
    .join("\n");
  return { ok: true, message: `为你找到 ${hits.length} 本相关书籍:\n${list}`, books: hits };
}

function parseAddQuery(query: string): { title: string; author: string; description: string } {
  const titleMatch = /《([^》]+)》/.exec(query);
  const title = (titleMatch ? titleMatch[1] : query.split(/\s+/)[0] ?? "").trim();
  const authorMatch = /作者\s*[：:]?\s*([^,，简介]+)/.exec(query);
  const author = authorMatch ? authorMatch[1].trim() : "";
  const descMatch = /简介\s*[：:]?\s*(?:是)?([^,，]+)/.exec(query);
  const description = descMatch ? descMatch[1].trim() : "";
  return { title, author, description };
}

function runAddTool(intent: Intent, deps: ChatDeps): ToolResult {
  const { title, author, description } = parseAddQuery(intent.query);
  if (!title) {
    return { ok: false, message: "想加哪本书?请告诉我书名,比如「加一本《局外人》」。" };
  }
  const missing = [
    !author.trim() && "作者",
    !description.trim() && "简介",
  ].filter(Boolean);
  if (missing.length > 0) {
    return {
      ok: false,
      message: `《${title}》还缺${missing.join("和")}。补全后再加一次,比如「加一本《局外人》,作者加缪,简介是讲荒诞主义的」,这样它更好被搜到。`,
    };
  }
  return deps.addBook({ title, author, description });
}

export function resolveIntent(raw: string, llm?: ILLMProvider | null): Promise<Intent | null> {
  if (llm?.configured) {
    return llm.decide(raw).then((dec) => (dec ? dec : parseIntent(raw)));
  }
  return Promise.resolve(parseIntent(raw));
}

export function agentForIntent(intent: Intent | null): AgentName {
  return agentForTool(intent?.tool ?? null);
}

export function executeIntent(
  intent: Intent | null,
  books: SearchableBook[],
  deps: ChatDeps = defaultDeps
): ChatReply {
  const agent = agentForIntent(intent);
  if (!intent) {
    return {
      message:
        "我还在学习中,目前能帮你借书、还书、找书和加书。试试「借百年孤独」「还百年孤独」「推荐讲认知心理学的书」或「加一本《局外人》,作者加缪」,也可以直接找我闲聊。",
      intent: null,
      agent,
    };
  }
  if (intent.tool !== "add" && books.length === 0) {
    return {
      message: "书架现在是空的。你可以说「加一本《书名》,作者姓名」先把我第一本书放上去。",
      intent,
      agent,
    };
  }
  if (intent.tool === "search") {
    const result = runSearchTool(intent, books);
    return {
      message: result.message,
      changed: result.changed,
      bookId: result.bookId,
      intent,
      agent,
      books: result.books,
    };
  }
  const result = intent.tool === "add" ? runAddTool(intent, deps) : runLendTool(intent, books, deps);
  return {
    message: result.message,
    changed: result.changed,
    bookId: result.bookId,
    intent,
    agent,
  };
}

function runFindThenLend(raw: string, books: SearchableBook[], deps: ChatDeps): ChatReply | null {
  const seq = detectFindThenLend(raw);
  if (!seq) return null;
  const intent: Intent = { tool: seq.lend, query: seq.find };
  const hits = keywordSearcher.search(seq.find, books);
  if (hits.length === 0) {
    return { message: `没找到和「${seq.find}」相关的书,暂时没法帮你${seq.lend === "borrow" ? "借" : "还"}。`, intent, agent: "circulation", books: [] };
  }
  const book = hits[0];
  const result =
    seq.lend === "borrow" ? deps.borrowBook(book.id) : deps.returnBook(book.id);
  return {
    message: result.message,
    changed: result.changed,
    bookId: result.bookId,
    intent,
    agent: "circulation",
    books: hits,
  };
}

export function handleChat(
  raw: string,
  books: SearchableBook[],
  deps: ChatDeps = defaultDeps
): ChatReply {
  return executeIntent(parseIntent(raw), books, deps);
}

export async function handleChatMessage(
  raw: string,
  books: SearchableBook[],
  deps: ChatDeps = defaultDeps,
  llm?: ILLMProvider | null,
  resolvedIntent?: Intent | null
): Promise<ChatReply> {
  const sequenced = runFindThenLend(raw, books, deps);
  if (sequenced) {
    const agent: AgentName = "circulation";
    if (llm?.configured) {
      const generated = await llm.reply({
        message: raw,
        intent: sequenced.intent ?? { tool: "borrow", query: "" },
        result: { message: sequenced.message, changed: sequenced.changed },
        books: trimContext(agent, books),
        agent,
      });
      if (generated) return { ...sequenced, message: generated };
    }
    return sequenced;
  }
  const intent = resolvedIntent ?? (await resolveIntent(raw, llm));
  const agent = agentForIntent(intent);
  const local = executeIntent(intent, books, deps);
  if (llm?.configured) {
    const generated = await llm.reply({
      message: raw,
      intent,
      result: local,
      books: trimContext(agent, books),
      agent,
    });
    if (generated) {
      return { ...local, message: generated };
    }
  }
  return local;
}