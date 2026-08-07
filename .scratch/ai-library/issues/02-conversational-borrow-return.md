# 02 — Conversational borrow/return (tracer bullet)

**What to build:** the end-to-end behaviour this ticket makes work, from the user's perspective — not a layer-by-layer implementation list.

A user talks to the app: "borrow 百年孤独" and the book leaves the shelf and becomes unavailable to others; "return it" brings it back. Borrowing and returning happen purely through natural language in a chat surface — no forms, no buttons. Book state changes are highlighted in the shelf as they happen, and the state survives restarts.

This is the project's tracer bullet: it proves the whole AI-native loop (conversational surface → tool layer → book state machine → persistent storage → UI highlight) works end to end.

**Blocked by:** 01 — Catalog bootstrap (needs a populated catalog to lend from).

**Status:** ready-for-agent

- [x] A chat surface accepts natural-language borrow/return commands and performs the action
- [x] Book state machine is exactly `available` ⇄ `borrowed` (ADR-0002 — no reservation/overdue states)
- [x] State persists across restarts and is reflected in the shelf, with the change highlighted
- [x] A failed borrow (already borrowed / not found) is answered conversationally, never silently claimed
