import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { listBooks, seedIfEmpty } from "./db.js";
import { seedCatalog } from "./catalog.js";
import { handleChatMessage } from "./chat.js";
import { OpenAICompatibleProvider } from "./llm.js";
import { recordLLMLog, listLLMLogs } from "./llm-log.js";
import { runTool } from "./tools.js";
import { borrowBook, returnBook, addBook } from "./db.js";

seedIfEmpty(seedCatalog);

const app = express();
const port = Number(process.env.PORT ?? 3000);
const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");
const llm = new OpenAICompatibleProvider();

app.use(express.static(publicDir));
app.use(express.json());

app.get("/api/books", (_req, res) => {
  res.json({ books: listBooks() });
});

app.get("/api/status", (_req, res) => {
  res.json({ llmConfigured: llm.configured });
});

app.get("/api/llm-logs", (req, res) => {
  const rawId = Number(req.query.id);
  if (Number.isFinite(rawId) && rawId > 0) {
    const match = listLLMLogs(200).find((row) => row.id === rawId);
    res.json({ log: match ?? null });
    return;
  }
  const rawLimit = Number(req.query.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 200) : 50;
  res.json({ logs: listLLMLogs(limit) });
});

/**
 * Tool surface for external agents (Paperclip). Unauthenticated and bound to the
 * same host as the rest of the demo — anyone who can reach the port can change
 * the shelf, same caveat as `/api/chat`. Keep it on loopback.
 */
app.post("/api/tools/:tool", (req, res) => {
  const body = typeof req.body === "object" && req.body !== null ? req.body : {};
  const outcome = runTool({ ...body, tool: req.params.tool }, {
    listBooks,
    borrowBook,
    returnBook,
    addBook,
  });
  res.status(outcome.ok ? 200 : 400).json(outcome);
});

app.post("/api/chat", async (req, res) => {
  const message = typeof req.body?.message === "string" ? req.body.message : "";
  if (!message.trim()) {
    res.status(400).json({ reply: { message: "请说点什么。" } });
    return;
  }
  const books = listBooks().map((b) => ({
    id: b.id,
    title: b.title,
    author: b.author,
    description: b.description,
    tags: b.tags,
    state: b.state,
  }));
  const provider = llm.configured ? new OpenAICompatibleProvider(llm.config) : llm;
  const reply = await handleChatMessage(message, books, undefined, provider);
  const logId = recordLLMLog({
    message,
    agent: reply.agent ?? "librarian",
    intent: reply.intent ?? null,
    result: { message: reply.message, changed: reply.changed, bookId: reply.bookId },
    provider: provider.configured ? "openai" : "local",
    interactions: provider.interactions,
  });
  res.json({ reply: { ...reply, logId } });
});

app.listen(port, () => {
  console.log(`ai-library running at http://localhost:${port}`);
});