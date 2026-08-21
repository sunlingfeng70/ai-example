import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { appendFileSync, mkdirSync, existsSync } from "node:fs";
import {
  addBook,
  borrowBook,
  checkIdempotency,
  type IdempotencyCheck,
  listBooks,
  requestIdConflictMessage,
  returnBook,
  seedIfEmpty,
  storeIdempotencyResult,
  TOOL_ERROR_CODES,
} from "./db.js";
import { seedCatalog } from "./catalog.js";
import { handleChatMessage, agentForIntent, resolveIntent } from "./chat.js";
import { OpenAICompatibleProvider, type ILLMProvider, type OpenAIConfig } from "./llm.js";
import { recordLLMLog, listLLMLogs, type LLMInteraction } from "./llm-log.js";
import { isValidRequestId, REQUEST_ID_VALIDATION_MESSAGE } from "./request-id.js";
import { runTool, type ToolIdempotencyStore, type ToolOutcome, type ToolName } from "./tools.js";
import { MulticaBridge } from "./multica.js";
const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const logsDir = join(dirname(fileURLToPath(import.meta.url)), "..", "logs");
const today = new Date().toLocaleDateString("zh-CN", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).replace(/\//g, "-");
const logFile = join(logsDir, `access-${today}.log`);

if (!existsSync(logsDir)) {
  mkdirSync(logsDir, { recursive: true });
}

interface RouteLLMProvider extends ILLMProvider {
  readonly configured: boolean;
  readonly interactions: LLMInteraction[];
  readonly config?: OpenAIConfig;
}

interface CreateAppOptions {
  addBook?: typeof addBook;
  agentForIntent?: typeof agentForIntent;
  borrowBook?: typeof borrowBook;
  chatIdempotency?: ChatIdempotencyStore;
  disableAccessLog?: boolean;
  disableSeeding?: boolean;
  handleChatMessage?: typeof handleChatMessage;
  listBooks?: typeof listBooks;
  listLLMLogs?: typeof listLLMLogs;
  llm?: RouteLLMProvider;
  multica?: Pick<MulticaBridge, "handles" | "chat">;
  publicDir?: string;
  recordLLMLog?: typeof recordLLMLog;
  resolveIntent?: typeof resolveIntent;
  returnBook?: typeof returnBook;
  seedCatalog?: typeof seedCatalog;
  seedIfEmpty?: typeof seedIfEmpty;
  toolIdempotency?: ToolIdempotencyStore;
}

interface ChatIdempotencyStore {
  lookup<T>(requestId: string, request: unknown): IdempotencyCheck<T>;
  store(requestId: string, request: unknown, result: unknown): void;
}

interface ChatPayload {
  reply: Record<string, unknown>;
}

interface InFlightChatEntry {
  requestJson: string;
  waiters: Array<{
    resolve: (payload: ChatPayload) => void;
    reject: (reason?: unknown) => void;
  }>;
  result?: ChatPayload;
}

type ChatReservation =
  | { kind: "owner" }
  | { kind: "conflict"; message: string }
  | { kind: "replay"; result: ChatPayload }
  | { kind: "wait"; promise: Promise<ChatPayload> };

function defaultAccessLog(line: string): void {
  console.log(line.trimEnd());
  appendFileSync(logFile, line, "utf8");
}

function cloneProvider(provider: RouteLLMProvider): RouteLLMProvider {
  if (!provider.configured) {
    return provider;
  }
  if (provider instanceof OpenAICompatibleProvider) {
    return new OpenAICompatibleProvider(provider.config);
  }
  return provider;
}

function persistentToolIdempotency(): ToolIdempotencyStore {
  return {
    lookup(tool: ToolName, requestId: string, request: unknown) {
      return checkIdempotency<ToolOutcome>(requestId, tool, request);
    },
    store(tool: ToolName, requestId: string, request: unknown, result: ToolOutcome) {
      storeIdempotencyResult(requestId, tool, request, result);
    },
  };
}

function persistentChatIdempotency(): ChatIdempotencyStore {
  return {
    lookup(requestId, request) {
      return checkIdempotency(requestId, "chat", request);
    },
    store(requestId, request, result) {
      storeIdempotencyResult(requestId, "chat", request, result);
    },
  };
}

function isMainModule(): boolean {
  return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

function createInFlightChatRegistry() {
  const entries = new Map<string, InFlightChatEntry>();

  return {
    reserve(requestId: string, request: unknown): ChatReservation {
      const requestJson = JSON.stringify(request);
      const existing = entries.get(requestId);
      if (!existing) {
        entries.set(requestId, { requestJson, waiters: [] });
        return { kind: "owner" };
      }
      if (existing.requestJson !== requestJson) {
        return { kind: "conflict", message: requestIdConflictMessage("chat", requestId) };
      }
      if (existing.result) {
        return { kind: "replay", result: existing.result };
      }
      return {
        kind: "wait",
        promise: new Promise<ChatPayload>((resolve, reject) => {
          existing.waiters.push({ resolve, reject });
        }),
      };
    },

    fulfill(requestId: string, payload: ChatPayload): void {
      const entry = entries.get(requestId);
      if (!entry) {
        return;
      }
      entry.result = payload;
      for (const waiter of entry.waiters) {
        waiter.resolve(payload);
      }
      entry.waiters = [];
    },

    fail(requestId: string, error: unknown): void {
      const entry = entries.get(requestId);
      if (!entry) {
        return;
      }
      entries.delete(requestId);
      for (const waiter of entry.waiters) {
        waiter.reject(error);
      }
    },

    clear(requestId: string): void {
      entries.delete(requestId);
    },
  };
}

function sendChatInternalError(res: express.Response, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[chat] request failed: ${message}`);
  res.status(500).json({ error: { code: "INTERNAL_ERROR", message: "请求处理失败。" } });
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const app = express();
  const inFlightChats = createInFlightChatRegistry();
  const deps = {
    addBook: options.addBook ?? addBook,
    agentForIntent: options.agentForIntent ?? agentForIntent,
    borrowBook: options.borrowBook ?? borrowBook,
    handleChatMessage: options.handleChatMessage ?? handleChatMessage,
    listBooks: options.listBooks ?? listBooks,
    listLLMLogs: options.listLLMLogs ?? listLLMLogs,
    llm: options.llm ?? new OpenAICompatibleProvider(),
    multica: options.multica ?? new MulticaBridge(),
    publicDir: options.publicDir ?? publicDir,
    recordLLMLog: options.recordLLMLog ?? recordLLMLog,
    resolveIntent: options.resolveIntent ?? resolveIntent,
    returnBook: options.returnBook ?? returnBook,
    chatIdempotency: options.chatIdempotency ?? persistentChatIdempotency(),
    seedCatalog: options.seedCatalog ?? seedCatalog,
    seedIfEmpty: options.seedIfEmpty ?? seedIfEmpty,
    toolIdempotency: options.toolIdempotency ?? persistentToolIdempotency(),
  };

  if (!options.disableSeeding) {
    deps.seedIfEmpty(deps.seedCatalog);
  }

  app.use(express.static(deps.publicDir));
  app.use(express.json());

  if (!options.disableAccessLog) {
    app.use("/api", (req, _res, next) => {
      const timestamp = new Date().toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      });
      const body = req.method === "POST" ? ` ${JSON.stringify(req.body)}` : "";
      defaultAccessLog(`[${timestamp}] ${req.method} ${req.path}${body}\n`);
      next();
    });
  }

  app.get("/api/books", (_req, res) => {
    res.json({ books: deps.listBooks() });
  });

  app.get("/api/status", (_req, res) => {
    res.json({ llmConfigured: deps.llm.configured });
  });

  app.get("/api/openapi.json", (_req, res) => {
    res.sendFile(join(deps.publicDir, "openapi.json"));
  });

  app.get("/api/llm-logs", (req, res) => {
    const rawId = Number(req.query.id);
    if (Number.isFinite(rawId) && rawId > 0) {
      const match = deps.listLLMLogs(200).find((row) => row.id === rawId);
      res.json({ log: match ?? null });
      return;
    }
    const rawLimit = Number(req.query.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 50;
    res.json({ logs: deps.listLLMLogs(limit) });
  });

  app.post("/api/tools/:tool", (req, res) => {
    const body = typeof req.body === "object" && req.body !== null ? req.body : {};
    const outcome = runTool(
      { ...body, tool: req.params.tool },
      {
        listBooks: deps.listBooks,
        borrowBook: deps.borrowBook,
        returnBook: deps.returnBook,
        addBook: deps.addBook,
        idempotency: deps.toolIdempotency,
      }
    );
    res.status(outcome.ok ? 200 : 400).json(outcome);
  });

  app.post("/api/chat", async (req, res) => {
    if (req.body?.requestId !== undefined && typeof req.body.requestId !== "string") {
      res.status(400).json({ error: { code: TOOL_ERROR_CODES.INVALID_REQUEST, message: "requestId 必须是字符串。" } });
      return;
    }
    if (typeof req.body?.requestId === "string" && !isValidRequestId(req.body.requestId)) {
      res.status(400).json({ error: { code: TOOL_ERROR_CODES.INVALID_REQUEST, message: REQUEST_ID_VALIDATION_MESSAGE } });
      return;
    }
    const requestId = typeof req.body?.requestId === "string" ? req.body.requestId : undefined;
    const message = typeof req.body?.message === "string" ? req.body.message : "";
    if (!message.trim()) {
      res.status(400).json({ reply: { message: "请说点什么。" } });
      return;
    }

    const replay = requestId
      ? deps.chatIdempotency.lookup<ChatPayload>(requestId, { message })
      : ({ kind: "miss" } as IdempotencyCheck<ChatPayload>);
    if (replay.kind === "conflict") {
      res.status(400).json({
        error: {
          code: TOOL_ERROR_CODES.REQUEST_ID_CONFLICT,
          message: requestIdConflictMessage("chat", requestId as string),
        },
      });
      return;
    }
    if (replay.kind === "replay") {
      const reply = replay.result.reply;
      res.json({ reply: { ...reply, replayed: true } });
      return;
    }

    const reservation = requestId ? inFlightChats.reserve(requestId, { message }) : undefined;
    if (reservation?.kind === "conflict") {
      res.status(400).json({
        error: {
          code: TOOL_ERROR_CODES.REQUEST_ID_CONFLICT,
          message: reservation.message,
        },
      });
      return;
    }
    if (reservation?.kind === "replay") {
      res.json({ reply: { ...reservation.result.reply, replayed: true } });
      return;
    }
    if (reservation?.kind === "wait") {
      try {
        const payload = await reservation.promise;
        res.json({ reply: { ...payload.reply, replayed: true } });
      } catch (error) {
        sendChatInternalError(res, error);
      }
      return;
    }

    try {
      const books = deps.listBooks().map((b) => ({
        id: b.id,
        title: b.title,
        author: b.author,
        description: b.description,
        tags: b.tags,
        state: b.state,
      }));
      const provider = cloneProvider(deps.llm);
      const intent = await deps.resolveIntent(message, provider);
      const agent = deps.agentForIntent(intent);

      let payload: ChatPayload | undefined;

      if (deps.multica.handles(agent, intent)) {
        const startedAt = performance.now();
        try {
          const outcome = await deps.multica.chat(agent, message, intent);
          const logId = deps.recordLLMLog({
            message,
            agent,
            intent: intent ?? null,
            result: { message: outcome.message },
            provider: "multica",
            interactions: [
              ...provider.interactions,
              {
                phase: "reply",
                provider: "multica",
                systemPrompt: `Multica agent ${agent}(task ${outcome.taskId})`,
                userMessage: message,
                rawOutput: outcome.message,
                ok: true,
                durationMs: outcome.elapsedMs ?? Math.round(performance.now() - startedAt),
              },
            ],
          });
          payload = { reply: { message: outcome.message, intent, agent, logId } };
        } catch (err) {
          console.warn(
            `[multica] falling back to local rules: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }

      if (!payload) {
        const reply = await deps.handleChatMessage(message, books, undefined, provider, intent);
        const logId = deps.recordLLMLog({
          message,
          agent: reply.agent ?? "librarian",
          intent: reply.intent ?? null,
          result: { message: reply.message, changed: reply.changed, bookId: reply.bookId, books: reply.books },
          provider: provider.configured ? "openai" : "local",
          interactions: provider.interactions,
        });
        payload = { reply: { ...reply, logId } };
      }

      if (requestId) {
        deps.chatIdempotency.store(requestId, { message }, payload);
        inFlightChats.fulfill(requestId, payload);
      }
      res.json(payload);
    } catch (error) {
      if (requestId) {
        inFlightChats.fail(requestId, error);
      }
      sendChatInternalError(res, error);
    } finally {
      if (requestId) {
        inFlightChats.clear(requestId);
      }
    }
  });

  return app;
}

if (isMainModule()) {
  const port = Number(process.env.PORT ?? 3000);
  createApp().listen(port, () => {
    console.log(`ai-library running at http://localhost:${port}`);
  });
}
