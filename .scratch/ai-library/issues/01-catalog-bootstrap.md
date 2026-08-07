# 01 — Catalog bootstrap (seed data + shelf view)

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective — not a layer-by-layer implementation list.

When the user opens the app, they see a library catalog: a shelf of books (titles, authors, short descriptions) rendered in the UI. The catalog is pre-populated with a seed set of books so later tickets have content to search and lend, and persists across restarts.

**Blocked by:** None — can start immediately.

**Status:** ready-for-agent

- [ ] A shelf view renders a seed catalog of ~15–20 books with title, author, and description
- [ ] Catalog data persists across app restarts (single-file store, SQLite per ADR-0002)
- [ ] The term "Book" / "Catalog" follows the CONTEXT.md glossary (no "Item", no "Inventory")
