import { borrowBook, returnBook, type ToolResult } from "./db.js";
import { parseIntent, type Intent } from "./interpreter.js";

export interface ChatReply {
  message: string;
  changed?: boolean;
  bookId?: number;
}

interface SimpleBook {
  id: number;
  title: string;
  state: "available" | "borrowed";
}

function extractTitle(raw: string): string {
  const unquoted = raw.replace(/[《》"「」『』]/g, "").trim();
  return unquoted.replace(/^(这本书|本书|那本书|它)/, "").trim();
}

function matchBookId(target: string, books: SimpleBook[]): number | undefined {
  if (!target) return undefined;
  const exact = books.find((b) => b.title === target);
  if (exact) return exact.id;
  const partial = books.find((b) => b.title.includes(target) || target.includes(b.title));
  return partial?.id;
}

function runTool(intent: Intent, books: SimpleBook[]): ToolResult {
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

export function handleChat(raw: string, books: SimpleBook[]): ChatReply {
  const intent = parseIntent(raw);
  if (!intent) {
    return {
      message: "我还在学习中,目前能帮你借书和还书。试试说「借百年孤独」或「还百年孤独」。",
    };
  }
  const result = runTool(intent, books);
  return {
    message: result.message,
    changed: result.changed,
    bookId: result.bookId,
  };
}