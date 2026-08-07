import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { listBooks, seedIfEmpty } from "./db.js";
import { seedCatalog } from "./catalog.js";
import { handleChat } from "./chat.js";

seedIfEmpty(seedCatalog);

const app = express();
const port = Number(process.env.PORT ?? 3000);
const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

app.use(express.static(publicDir));
app.use(express.json());

app.get("/api/books", (_req, res) => {
  res.json({ books: listBooks() });
});

app.post("/api/chat", (req, res) => {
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
  res.json({ reply: handleChat(message, books) });
});

app.listen(port, () => {
  console.log(`ai-library running at http://localhost:${port}`);
});