# 04 — Manual book additions

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective — not a layer-by-layer implementation list.

A user adds a book to the catalog by conversation: "加一本书《局外人》,作者加缪,简介是…" — the book appears on the shelf immediately and is then borrowable and searchable like the seeded books. The catalog is no longer locked to seed data (ADR-0002: seed + manual additions).

**Blocked by:** 02 — Conversational borrow/return (needs the chat surface and catalog write path).

**Status:** ready-for-agent

- [ ] A conversational command adds a book to the catalog with title, author, and description
- [ ] Newly added books are immediately visible on the shelf and available to borrow/search
- [ ] Added books persist across restarts
