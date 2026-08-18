# AI Library CLI Harness

Use `cli-anything-ai-library` against the running AI Library HTTP server only.

## Commands

- `search QUERY`
- `borrow QUERY`
- `return QUERY`
- `add --title TITLE --author AUTHOR --description DESCRIPTION`
- `chat MESSAGE`

## Contract

- Base URL precedence: `--base-url` > `AI_LIBRARY_URL` > `http://127.0.0.1:3100`
- `borrow` and `return` always send `exactTitle=true`
- `borrow`, `return`, `add`, and `chat` auto-generate UUID v4 request IDs unless `--request-id` is supplied
- Same request ID plus same normalized request replays the first completed result and marks it `replayed: true`
- Same request ID plus different normalized request returns `REQUEST_ID_CONFLICT`
- `search` has no request ID
- Default output is one JSON envelope
- `--human` prints only the server message
- Use direct tools for deterministic actions (`search`, `borrow`, `return`, `add`); use `chat` for natural-language replies

## Exit Codes

- `0` success
- `2` business failure
- `3` network, timeout, protocol, or invalid JSON failure

## Safety

- Do not start or manage the Node server
- Do not touch SQLite directly
- Do not auto-retry requests
