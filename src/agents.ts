import type { ToolName } from "./interpreter.js";
import type { SearchableBook } from "./search.js";

export type AgentName = "circulation" | "reference" | "librarian";

/** The minimal shelf view the circulation agent may see: title + state only. */
export type CirculationBook = Pick<SearchableBook, "id" | "title" | "state">;

/**
 * One agent's remit, shared by every surface that speaks for it: the in-process
 * reply prompt (src/llm.ts) and the instructions of its Multica counterpart
 * (ADR-0006), so the two cannot drift apart.
 */
export interface AgentSpec {
  name: AgentName;
  tools: ToolName[];
  role: string;
  boundary: string;
  tone: string;
}

export const AGENT_SPECS: Record<AgentName, AgentSpec> = {
  circulation: {
    name: "circulation",
    tools: ["borrow", "return"],
    role: "你是图书馆借阅台的工作人员。你只负责办理借书和还书,不问别的事。",
    boundary: "找书推荐和登记新书请礼貌地引导读者去对应的柜台。",
    tone: "回复要简短、干练,直接说办理结果和一句提醒,不寒暄、不列举书架。",
  },
  reference: {
    name: "reference",
    tools: ["search"],
    role: "你是图书馆参考咨询台馆员。你负责帮读者找书和推荐,不办理借还,也不登记新书。",
    boundary: "借书还书和登记新书请礼貌地引导读者去对应的柜台。",
    tone: "回复要亲切、精炼,直接给出结果和一句简短点评。可以问一句是否要借出。",
  },
  librarian: {
    name: "librarian",
    tools: ["add"],
    role: "你是图书馆的图书管理员。你负责登记新书入库、以及日常的闲聊答疑。借书还书和查书请礼貌地引导读者去对应的柜台。",
    boundary: "借书还书和查书请礼貌地引导读者去对应的柜台。",
    tone: "回复要亲切、详尽,可以多解释两句。",
  },
};

export const AGENTS: { name: AgentName; tools: ToolName[] }[] = Object.values(AGENT_SPECS).map(
  ({ name, tools }) => ({ name, tools })
);

export function agentForTool(tool: ToolName | null): AgentName {
  if (tool === "borrow" || tool === "return") return "circulation";
  if (tool === "search") return "reference";
  // Fallback terminal: unparsed chat/casual talk lands with the librarian.
  return "librarian";
}

export function trimToCirculationView(books: SearchableBook[]): CirculationBook[] {
  return books.map((b) => ({ id: b.id, title: b.title, state: b.state }));
}

export function trimContext(agent: AgentName, books: SearchableBook[]): SearchableBook[] | CirculationBook[] {
  return agent === "circulation" ? trimToCirculationView(books) : books;
}

const SHELF_LABEL: Record<AgentName, string> = {
  circulation: "当前书架(只供确认书是否存在,不要逐本列出):",
  reference: "当前书架(供检索参考):",
  librarian: "当前书架(供参考):",
};

const CLOSING: Record<AgentName, string> = {
  circulation: "请给出 1-2 句简短回复。",
  reference: "请给出简洁的推荐回复。",
  librarian: "请给出自然友好的回复。",
};

export function agentVoice(agent: AgentName, raw: string, books: SearchableBook[] | CirculationBook[]): string {
  const spec = AGENT_SPECS[agent];
  const shelf = books
    .map((b) => `- 《${b.title}》${"author" in b ? b.author : ""}(${b.state === "borrowed" ? "已借出" : "在馆"})`)
    .join("\n");
  return [
    spec.role,
    spec.tone,
    `用户的消息:${raw}`,
    `${SHELF_LABEL[agent]}\n${shelf || "(空)"}`,
    CLOSING[agent],
  ].join("\n");
}
