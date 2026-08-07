# 03 — Semantic search (meaning, not keywords)

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective — not a layer-by-layer implementation list.

A user asks the chat "推荐讲认知心理学的书" and gets books whose descriptions are about cognitive psychology, even when the words don't literally appear in the title. Search works by meaning against the catalog, not by exact keyword match. The retrieval engine exposes a stable seam so a real embedding-based backend can be plugged in later (ADR-0001 pluggable AI layer); locally it degrades to fuzzy/tag matching so it runs with no external dependencies.

**Blocked by:** 01 — Catalog bootstrap (needs the catalog to search over).

**Status:** ready-for-agent

- [x] A natural-language search query returns semantically relevant books (verified with at least one query whose match is in the description/tags, not the title)
- [x] Retrieval is exposed through the same tool surface as borrow/return (ADR-0001)
- [x] With no model key configured, search still works via local fallback (no hard dependency)
