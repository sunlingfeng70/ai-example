import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENT_SPECS, type AgentName } from "./agents.js";
import type { Intent, ToolName } from "./interpreter.js";

export interface MulticaConfig {
  serverUrl: string;
  workspaceId: string;
  token: string;
}

export type MulticaAgentMapping = Partial<Record<AgentName, string>>;

export interface MulticaBridgeOptions {
  config?: MulticaConfig;
  agents?: MulticaAgentMapping;
  timeoutMs?: number;
  pollIntervalMs?: number;
  warn?: (reason: string) => void;
}

export interface MulticaOutcome {
  message: string;
  taskId: string;
  elapsedMs?: number;
}

interface SessionMessage {
  role?: string;
  content?: string;
  task_id?: string;
  elapsed_ms?: number;
  failure_reason?: string | null;
}

/**
 * Only a positively identified `search` may cross the bridge, and only to the
 * agent that owns it. Once a message is dispatched, a timeout means "outcome
 * unknown", not "nothing happened" — the remote task can still land minutes
 * later, so a local retry would run a write twice. An absent intent is NOT a
 * search: an unparsed message routes to the librarian, whose remote agent can
 * add books (ADR-0006).
 */
const BRIDGEABLE: readonly { agent: AgentName; tool: ToolName }[] = [
  { agent: "reference", tool: "search" },
];

function isBridgeable(agent: AgentName, intent: Intent | null): boolean {
  return BRIDGEABLE.some((b) => b.agent === agent && b.tool === intent?.tool);
}

const DEFAULT_SERVER_URL = "https://api.multica.ai";
const CLI_CONFIG_PATH = join(homedir(), ".multica", "config.json");

const defaultWarn = (reason: string): void => {
  console.warn(`[multica] ${reason}`);
};

function readString(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === "string" && value.trim() ? value : "";
}

/** Malformed input must not disable the deadline, so anything non-positive falls back. */
function positiveMs(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Reuses the Multica CLI's own credentials so the demo needs no second setup. */
function configFromCli(): MulticaConfig {
  let file: Record<string, unknown> = {};
  if (existsSync(CLI_CONFIG_PATH)) {
    try {
      file = JSON.parse(readFileSync(CLI_CONFIG_PATH, "utf8")) as Record<string, unknown>;
    } catch (err) {
      console.warn(`[multica] 读取 ${CLI_CONFIG_PATH} 失败,忽略:${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return {
    serverUrl: process.env.MULTICA_SERVER_URL || readString(file, "server_url") || DEFAULT_SERVER_URL,
    workspaceId: process.env.MULTICA_WORKSPACE_ID || readString(file, "workspace_id"),
    token: process.env.MULTICA_TOKEN || readString(file, "token"),
  };
}

function mappingFromEnv(): MulticaAgentMapping {
  const mapping: MulticaAgentMapping = {};
  const circulation = process.env.MULTICA_AGENT_CIRCULATION;
  const reference = process.env.MULTICA_AGENT_REFERENCE;
  const librarian = process.env.MULTICA_AGENT_LIBRARIAN;
  if (circulation) mapping.circulation = circulation;
  if (reference) mapping.reference = reference;
  if (librarian) mapping.librarian = librarian;
  return mapping;
}

export function toolBaseUrl(): string {
  return process.env.AI_LIBRARY_TOOL_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3100}`;
}

const TOOL_HINT: Record<AgentName, string> = {
  circulation: [
    "- 借书:curl -s -X POST {BASE}/api/tools/borrow -H \"Content-Type: application/json\" -d '{\"tool\":\"borrow\",\"query\":\"<书名>\"}'",
    "- 还书:curl -s -X POST {BASE}/api/tools/return -H \"Content-Type: application/json\" -d '{\"tool\":\"return\",\"query\":\"<书名>\"}'",
  ].join("\n"),
  reference: [
    "- 查书:curl -s -X POST {BASE}/api/tools/search -H \"Content-Type: application/json\" -d '{\"tool\":\"search\",\"query\":\"<主题关键词>\"}'",
  ].join("\n"),
  librarian: [
    "- 加书:curl -s -X POST {BASE}/api/tools/add -H \"Content-Type: application/json\" -d '{\"tool\":\"add\",\"title\":\"<书名>\",\"author\":\"<作者>\",\"description\":\"<简介>\"}'",
  ].join("\n"),
};

/**
 * Renders a Multica agent's instructions from the shared spec, so its remit and
 * voice track src/agents.ts instead of being hand-edited in the Multica UI. The
 * tool base URL is injected rather than baked in, because the port is a property
 * of wherever this repo happens to be running.
 */
export function multicaInstructions(agent: AgentName, baseUrl: string): string {
  const spec = AGENT_SPECS[agent];
  return [
    `${spec.role}${spec.boundary}`,
    "",
    "## 取数方式(唯一途径)",
    "",
    "用下面的工具端点取数,不要凭记忆编造:",
    TOOL_HINT[agent].replaceAll("{BASE}", baseUrl),
    "",
    "## 回复要求",
    "",
    `- ${spec.tone}`,
    "- 回复用聊天口吻,1-3 句话,不要列工作报告、不要复述 JSON、不要输出系统内部信息。",
    "- 工具端点连接失败时,如实说明暂时无法查询,绝不编造书目。",
  ].join("\n");
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export class MulticaBridge {
  readonly configured: boolean;
  readonly agents: MulticaAgentMapping;
  private readonly config: MulticaConfig;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly warn: (reason: string) => void;
  private readonly sessions = new Map<AgentName, string>();

  constructor(options: MulticaBridgeOptions = {}) {
    this.config = options.config ?? configFromCli();
    this.agents = options.agents ?? mappingFromEnv();
    this.configured = Boolean(this.config.token && this.config.workspaceId);
    // Measured round-trips ran 31-135s, so a short timeout would fall back on
    // most successful searches. Overridable because it is a UX tradeoff, not a
    // property of the protocol (ADR-0006).
    this.timeoutMs = options.timeoutMs ?? positiveMs(process.env.MULTICA_TIMEOUT_MS, 150_000);
    this.pollIntervalMs = options.pollIntervalMs ?? 3_000;
    this.warn = options.warn ?? defaultWarn;
  }

  handles(agent: AgentName, intent?: Intent | null): boolean {
    if (!this.configured || !this.agents[agent]) return false;
    return isBridgeable(agent, intent ?? null);
  }

  /** Every call is abortable, otherwise one hung socket outlives the deadline. */
  private async request<T>(path: string, init: RequestInit = {}, budgetMs?: number): Promise<T> {
    const signal = AbortSignal.timeout(Math.max(1, Math.min(budgetMs ?? this.timeoutMs, this.timeoutMs)));
    const res = await fetch(`${this.config.serverUrl}${path}`, {
      ...init,
      signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.config.token}`,
        "X-Workspace-ID": this.config.workspaceId,
        ...(init.headers ?? {}),
      },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Multica ${init.method ?? "GET"} ${path} → HTTP ${res.status} ${body.slice(0, 160)}`);
    }
    return (await res.json()) as T;
  }

  private async sessionFor(agent: AgentName, agentId: string): Promise<string> {
    const existing = this.sessions.get(agent);
    if (existing) return existing;
    const session = await this.request<{ id: string }>("/api/chat/sessions", {
      method: "POST",
      body: JSON.stringify({ agent_id: agentId, title: "ai-library bridge" }),
    });
    this.sessions.set(agent, session.id);
    return session.id;
  }

  /**
   * Dispatches one message and waits for that task's assistant reply.
   *
   * Completion is read from the chat session, not from
   * `/api/tasks/:id/messages`: the latter stays empty for the whole run, so it
   * cannot distinguish "still working" from "failed". Session messages carry
   * `failure_reason`, which lets a failed task fail fast instead of waiting out
   * the timeout. Throws on failure/timeout so the caller can fall back.
   */
  async chat(agent: AgentName, message: string, intent: Intent | null): Promise<MulticaOutcome> {
    if (!isBridgeable(agent, intent)) {
      throw new Error(
        `Multica bridge is read-only; ${agent}/${intent?.tool ?? "unparsed"} stays on the local path`
      );
    }
    const agentId = this.agents[agent];
    if (!agentId) throw new Error(`no Multica agent mapped for "${agent}"`);

    const sessionId = await this.sessionFor(agent, agentId);
    let dispatched: { task_id?: string };
    try {
      dispatched = await this.request<{ task_id?: string }>(
        `/api/chat/sessions/${sessionId}/messages`,
        { method: "POST", body: JSON.stringify({ content: message }) }
      );
    } catch (err) {
      // A cached session can be expired or deleted remotely; drop it so the
      // next message opens a fresh one instead of failing until restart.
      this.sessions.delete(agent);
      throw err;
    }
    const taskId = dispatched.task_id;
    if (!taskId) throw new Error("Multica accepted the message but returned no task id");

    const deadline = Date.now() + this.timeoutMs;
    for (let attempt = 0; ; attempt += 1) {
      if (attempt > 0) await sleep(this.pollIntervalMs);
      let messages: SessionMessage[];
      try {
        messages = await this.request<SessionMessage[]>(`/api/chat/sessions/${sessionId}/messages`);
      } catch (err) {
        this.warn(`poll failed: ${err instanceof Error ? err.message : String(err)}`);
        messages = [];
      }
      const reply = messages.find((m) => m.role === "assistant" && m.task_id === taskId);
      if (reply?.failure_reason) {
        throw new Error(`Multica task ${taskId} failed (${reply.failure_reason}): ${reply.content ?? ""}`.trim());
      }
      if (reply?.content?.trim()) {
        return { message: reply.content.trim(), taskId, elapsedMs: reply.elapsed_ms };
      }
      if (Date.now() >= deadline) {
        throw new Error(`Multica agent "${agent}" did not reply within ${this.timeoutMs}ms (task ${taskId})`);
      }
    }
  }
}
