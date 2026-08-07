# AI-Example Library

An AI-native book lending system. The system's primary operation surface is natural language — users borrow, search, and manage books by conversing with the system, not by filling forms. It demonstrates how AI capabilities (intent understanding, semantic search) replace the informational CRUD of a traditional management system.

## Language

**Book**:
An individual tally from the seed catalog that can be borrowed, searched, and returned. The atomic lendable unit.
_Avoid_: Item, copy, title, record

**Bibliothèque (Catalog)**:
The set of books the system knows about and can lend. Populated from seed data and expanded by manual additions.
_Avoid_: Inventory, database, collection (unless specifically about a grouped subset)

**Borrow**:
The act of a user taking a book out. Puts a book into the `borrowed` state.
_Avoid_: Checkout, lend, loan

**Return**:
The act of a user giving a book back. Puts a book into the `available` state.
_Avoid_: Check-in, give back

**Add**:
The act of a user registering a new book into the catalog through conversation. Creates a fresh `available` book that is then borrowable and searchable like any seeded book. Requires title, author, and description.
_Avoid_: Insert, create, import

**Borrowed**:
Book state meaning currently held out and unavailable to others.
_Avoid_: Out, taken, on loan

**Available**:
Book state meaning present in the catalog and free to be borrowed.
_Avoid_: In stock, free, not borrowed

**Conversational Interaction**:
The user's primary way of operating the system — issuing borrow/search/return/add commands in natural language through a chat surface.
_Avoid_: Commands pushing buttons, form-based operation

**Semantic Search**:
Finding books by meaning (semantic similarity) rather than literal keyword match.
_Avoid_: Full-text search, keyword search

**Tool**:
A discrete capability the AI layer can invoke — add a book, borrow a book, return a book, or search the catalog. The shared vocabulary between the conversational surface and the lending logic.
**pluggable AI layer**:
An abstraction above the tools: in local-simulation mode rules map intent to tools; with a real model key the same tools are called by the model. The book business logic doesn't change.
_Avoid_: AI model, agent

## Rules

- **Borrow / Return** always end in a state change (`available` ⇄ `borrowed`); a conversation never silently claims to act.
- **Book state changes are highlighted** in the interface when the AI performs them.
- **Search always returns books** — empty result is allowed, but the surface never crashes.
- Glossary is the single source of truth for naming in issues, specs, and code. Don't drift to synonyms marked `_Avoid_`.