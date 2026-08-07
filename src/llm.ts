import type { ToolName } from "./interpreter.js";

export interface LLMDecision {
  tool: ToolName;
  query: string;
}

export interface ILLMProvider {
  readonly configured: boolean;
  decide(message: string): Promise<LLMDecision | null>;
}

export interface OpenAIConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

function configFromEnv(): OpenAIConfig {
  return {
    apiKey: process.env.LLM_API_KEY,
    baseUrl: process.env.LLM_BASE_URL ?? "https://api.openai.com/v1",
    model: process.env.LLM_MODEL ?? "gpt-4o-mini",
  };
}

function routingPrompt(): string {
  return [
    "你是图书管理助手的意图解析器,把用户的中文需求映射到唯一一个工具。",
    "只能输出一行 JSON,格式: {\"tool\":\"borrow|return|search|add\",\"query\":\"...\"}",
    "工具选择规则:",
    "- 用户要登记/录入一本新书,且说出书名(常含「加一本书」「新增」「添加」「入库」)→ tool=add,query 填书名",
    "- 用户要借走某本已有的书 → tool=borrow,query 填书名",
    "- 用户要归还某本借出的书 → tool=return,query 填书名",
    "- 其余请求(找书、推荐、询问书架)→ tool=search,query 填用户的查找意图",
    "query 保留用户的原始表达,不缩写、不加评论。",
  ].join("\n");
}

function stripCodeFence(content: string): string {
  const withoutFence = content.replace(/```(?:json)?\s*/gi, "").replace(/```/g, "").trim();
  const start = withoutFence.indexOf("{");
  const end = withoutFence.lastIndexOf("}");
  return start >= 0 && end > start ? withoutFence.slice(start, end + 1) : content;
}

export function parseDecision(content: string): LLMDecision | null {
  const candidate = stripCodeFence(content);
  try {
    const parsed = JSON.parse(candidate) as Partial<LLMDecision>;
    if (parsed.tool && parsed.query) return { tool: parsed.tool, query: String(parsed.query) };
    return null;
  } catch {
    return null;
  }
}

export type WarnFn = (reason: string) => void;

const defaultWarn: WarnFn = (reason) => {
  console.warn(`[llm] falling back to local rules: ${reason}`);
};

export class OpenAICompatibleProvider implements ILLMProvider {
  readonly configured: boolean;
  readonly config: OpenAIConfig;
  private readonly warn: WarnFn;

  constructor(config: OpenAIConfig = configFromEnv(), warn: WarnFn = defaultWarn) {
    this.config = config;
    this.configured = Boolean(config.apiKey);
    this.warn = warn;
  }

  async decide(message: string): Promise<LLMDecision | null> {
    if (!this.configured) return null;
    let res: Response;
    try {
      res = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.config.apiKey}`,
        },
        body: JSON.stringify({
          model: this.config.model,
          temperature: 0,
          messages: [{ role: "system", content: routingPrompt() }, { role: "user", content: message }],
        }),
      });
    } catch (err) {
      const cause = err instanceof Error ? ((err.cause as { code?: string })?.code ?? err.message) : String(err);
      this.warn(`request to ${this.config.baseUrl} failed (${cause})`);
      return null;
    }
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      this.warn(`model ${this.config.model} returned HTTP ${res.status} ${body.slice(0, 120)}`);
      return null;
    }
    const data = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string } }[];
    } | null;
    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      this.warn(`model ${this.config.model} returned no content`);
      return null;
    }
    const decision = parseDecision(content);
    if (!decision) {
      this.warn(`could not parse a tool decision from: ${content.slice(0, 120)}`);
    }
    return decision;
  }
}