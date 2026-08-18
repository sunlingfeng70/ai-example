# Spec: AI Library CLI-Anything Harness

## Objective

Create `cli-anything-ai-library`, a Python command-line client for the running AI Library Express server. It serves external agents first and people second: direct commands call the Tool Surface deterministically, while `chat` forwards complete natural-language messages to the existing chat API.

Success means an agent can search, borrow, return, add, or chat through a stable JSON interface without direct SQLite access, can replay completed writes with a request ID, and can safely avoid partial-title borrow/return mistakes.

## Tech Stack

- Server: Node.js 22, TypeScript, Express 4, `node:sqlite`, Vitest.
- Harness: Python 3.10+, Click, requests.
- Packaging: CLI-Anything-compatible Python package in `agent-harness/`, installed editable.

## Commands

```bash
npm run typecheck
npm test
npm start

python -m pip install -e ./agent-harness
python -m pytest agent-harness/tests
cli-anything-ai-library search "认知心理学"
cli-anything-ai-library borrow "百年孤独" --request-id borrow-001
cli-anything-ai-library return "百年孤独"
cli-anything-ai-library add --title "局外人" --author "加缪" --description "讲荒诞主义的小说"
cli-anything-ai-library chat "推荐一本讲认知心理学的书"
```

Service location precedence is `--base-url` > `AI_LIBRARY_URL` > `http://127.0.0.1:3100`. Tool commands default to a 30-second deadline and chat to 180 seconds; both support `--timeout-seconds`.

## Project Structure

```text
src/db.ts                         SQLite storage, idempotency records, DB path configuration
src/tools.ts                      Tool Surface validation, exact-title behavior, replay contracts
src/server.ts                     HTTP routes, chat request replay and error status mapping
src/*.test.ts                     Vitest public-contract coverage
public/openapi.json               Updated HTTP API contract
agent-harness/
  pyproject.toml                  Python package metadata and console script
  cli_anything/ai_library/
    ai_library_cli.py             Click command groups and JSON/human rendering
    utils/ai_library_backend.py   HTTP client and response normalization
    SKILL.md                      Agent command and safety guidance
  tests/                          Python unit and Express black-box tests
docs/adr/0008-server-backed-agent-cli.md
```

## Code Style

Use existing TypeScript double quotes, explicit exported interfaces, and behavior-oriented Vitest names. Python uses type annotations, Click command functions, and small backend methods that return parsed HTTP JSON rather than leaking response objects.

```ts
expect(runTool({ tool: "borrow", query: "三体", exactTitle: true }, deps))
  .toEqual({ ok: false, message: "书架上没有找到「三体」这本书。" });
```

```python
result = backend.borrow("百年孤独", request_id="borrow-001")
assert result["ok"] is True
```

## Testing Strategy

Public seams only:

1. **Node Tool Surface**: exact-title borrow/return, request-id replay, conflict detection, and existing loose-match compatibility.
2. **Node Chat API**: request-id response replay, request conflict, and no caching of transport failures.
3. **Python CLI unit tests**: command parsing, base URL precedence, JSON envelope, human output, timeout/error mapping, and exit codes using mock HTTP responses.
4. **Python black-box test**: launch Express with `AI_LIBRARY_DB_PATH` set to a temporary SQLite file, call installed harness commands, then verify search/borrow/return/add/chat behavior, exact matching, replay, and isolated data.

Never query SQLite behind the command/API seam to assert CLI behavior. Use a new temporary database per black-box test run.

## Boundaries

- **Always**: preserve existing HTTP clients unless they opt into new fields; validate untrusted request input; return structured CLI JSON; run Node and Python tests before declaring success; keep CLI out of direct SQLite access.
- **Ask first**: add server authentication; publish PyPI/CLI-Hub package; change base URL defaults; add automatic retries; change Web UI behavior.
- **Never**: auto-start Node from the Python CLI; silently retry writes; treat a timeout as a completed write; cache service/network/protocol failures; use partial Book titles for CLI borrow/return; commit credentials or generated database files.

## Success Criteria

- `cli-anything-ai-library` exposes `search`, `borrow`, `return`, `add`, and `chat`.
- Default output is one valid JSON envelope; `--human` prints only the server message.
- Business failures exit 2; service/timeout/protocol failures exit 3.
- Direct borrow/return requests use strict title equality; existing clients remain able to use partial matching without `exactTitle`.
- All potentially mutating commands accept/generate request IDs. Same normalized request replays one completed result; changed request with same ID returns `REQUEST_ID_CONFLICT`.
- `POST /api/chat` accepts request IDs and replays a completed full reply without re-running intent resolution, tools, LLM, or Multica.
- `AI_LIBRARY_DB_PATH` isolates black-box test data without changing production default behavior.
- TypeScript diagnostics and tests pass; Python harness unit and real-server black-box tests pass.
- `SKILL.md` documents commands, JSON contract, error/exit codes, request replay, chat/direct-tool choice, and exact-title behavior.

## Open Questions

None for the first release. Authentication, API version negotiation, REPL mode, automatic retries, and package publication are explicitly deferred.
