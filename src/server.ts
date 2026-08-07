import express from "express";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { listBooks, seedIfEmpty } from "./db.js";
import { seedCatalog } from "./catalog.js";

seedIfEmpty(seedCatalog);

const app = express();
const port = Number(process.env.PORT ?? 3000);
const publicDir = join(dirname(fileURLToPath(import.meta.url)), "..", "public");

app.use(express.static(publicDir));
app.use(express.json());

app.get("/api/books", (_req, res) => {
  res.json({ books: listBooks() });
});

app.listen(port, () => {
  console.log(`ai-library running at http://localhost:${port}`);
});