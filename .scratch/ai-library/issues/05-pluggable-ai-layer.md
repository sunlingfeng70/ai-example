# 05 — Pluggable AI layer (real model + polish)

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective — not a layer-by-layer implementation list.

With a model key configured, the same conversational surface is driven by a real LLM instead of local rules — the model decides which tool to invoke (borrow/return/search) from natural language, and search can use real embeddings. Without a key, the app degrades gracefully to the local simulation. This ticket also hardens the edges: empty states, clear error messages, and a final pass on the interface so the demo feels complete.

**Blocked by:** 03 — Semantic search, and 04 — Manual book additions (the full tool set must exist before a real model drives it).

**Status:** ready-for-agent

- [ ] With a model key configured, a real LLM routes natural language to the correct tools; without a key, local simulation takes over with no code change to the business layer (ADR-0001)
- [ ] Empty catalog, failed borrow, and unrecognized queries each produce a clear conversational response
- [ ] Final UI polish: borrow state highlight, readable shelf, consistent error handling
