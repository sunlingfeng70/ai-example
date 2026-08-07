import { borrowBook, returnBook, type ToolResult } from "./db.js";
import { parseIntent, type Intent } from "./interpreter.js";
import { keywordSearcher, type SearchableBook } from "./search.js";

export interface ChatReply {
  message: string;
  changed?: boolean;
  bookId?: number;
}

interface LendableBook {
  id: number;
  title: string;
  state: "available" | "borrowed";
}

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

function runLendTool(intent: Intent, books: LendableBook[]): ToolResult {
  const target = extractTitle(intent.query);
  if (!target) {
    const verb = intent.tool === "borrow" ? "借" : "还";
    return { ok: false, message: `想${verb}哪本书呢?请告诉我书名。` };
  }
  const id = matchBookId(target, books);
  if (id === undefined) {
    return { ok: false, message: `书架上没有找到「${target}」这本书。` };
  }
  return intent.tool === "borrow" ? borrowBook(id) : returnBook(id);
}

function runSearchTool(intent: Intent, books: SearchableBook[]): ToolResult {
  const query = intent.query;
  if (!query) {
    return { ok: false, message: "想找什么主题的书呢?告诉我一个关键词,比如「认知」。" };
  }
  const hits = keywordSearcher.search(query, books);
  if (hits.length === 0) {
    return { ok: false, message: `没有找到和「${query}」相关的书。` };
  }
  const list = hits
    .map((h, i) => `${i + 1}.《${h.title}》${h.author}(${h.state === "borrowed" ? "已借出" : "在馆"})`)
    .join("\n");
  return { ok: true, message: `为你找到 ${hits.length} 本相关书籍:\n${list}` };
}

export function handleChat(raw: string, books: SearchableBook[]): ChatReply {
  const intent = parseIntent(raw);
  if (!intent) {
    return {
      message:
        "我还在学习中,目前能帮你借书、还书和找书。试试「借百年孤独」「还百年孤独」或「推荐讲认知心理学的书」。",
    };
  }
  const result =
    intent.tool === "search"
      ? runSearchTool(intent, books)
      : runLendTool(intent, books);
  return {
    message: result.message,
    changed: result.changed,
    bookId: result.bookId,
  };
}