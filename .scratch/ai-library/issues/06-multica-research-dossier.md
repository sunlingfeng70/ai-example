# 06 — Multica research dossier

## Scope

This note maps multica.ai as a target integration surface for the three existing personas in `src/agents.ts` (`circulation`, `reference`, `librarian`). It answers:

- what Multica is,
- how agents are defined and created,
- how a caller invokes an agent and gets a result,
- auth,
- tool/webhook support,
- pricing / limits / self-hosting,
- and what it appears to be built on.

## 1. What Multica is

Multica positions itself as an open-source workspace for human + agent teams: "Assign work to AI coding agents the way you'd assign it to a teammate." The homepage says agents report progress, raise blockers, and hand work back for review; the docs describe it as "Humans and agents, in one place." [Homepage](https://multica.ai/) [Docs](https://multica.ai/docs)

The repo README says the same thing more directly: "Multica is an open-source workspace where you assign work to AI coding agents the way you'd assign it to a teammate." It also says the platform is self-hostable and works with multiple agent CLIs. [README](https://raw.githubusercontent.com/multica-ai/multica/main/README.md)

Bottom line: this is not a generic chat SDK. It is a managed-agent/workspace platform with issues, comments, tasks, runtimes, skills, and automation.

## 2. Agent creation and definition

Public docs say an agent is "a reusable set of identity, capabilities, and execution configuration in a workspace." It is not a long-running process; it runs only when triggered. [Agents doc](https://multica.ai/docs/agents)

The docs enumerate the agent fields that matter:

- name, avatar, description,
- instructions,
- skills,
- runtime, model, thinking level,
- access,
- execution settings (concurrency, env vars, CLI args, MCP, external integrations). [Agents doc](https://multica.ai/docs/agents)

The create flow requires a working runtime first, and only two fields are strictly required at creation: name and runtime. By default, only the creator can run a new agent. [Create agent doc](https://multica.ai/docs/agents-create)

The CLI can create and copy agents. The docs show:

```bash
multica agent create \
  --name "Frontend Reviewer" \
  --runtime-id <runtime-id> \
  --description "Reviews frontend pull requests" \
  --instructions "Read the diff and tests first; post review conclusions only as issue comments."
```

[Create agent doc](https://multica.ai/docs/agents-create)

Source code confirms the API shape behind that UI/CLI. `CreateAgentRequest` includes at least `name`, `description`, `instructions`, `avatar_url`, and `runtime_id`. [CreateAgentRequest type](https://github.com/multica-ai/multica/blob/main/packages/core/types/agent.ts#L521-L530)

The frontend client posts to `POST /api/agents` to create an agent. [Api client](https://github.com/multica-ai/multica/blob/main/packages/core/api/client.ts#L1122-L1128)

Implication for this project: the three personas from `src/agents.ts` are a good fit conceptually, because Multica agents are defined by instructions + runtime + skills. But the exact shape you would import is not just a prompt; it is a workspace object with access, execution settings, and an assigned runtime.

## 3. Invocation model

Multica agents are triggered by work events, not by a free-standing "run agent" chat API. Public docs say the four triggers are:

- assign an issue,
- @-mention in a comment,
- direct chat,
- Autopilot (schedule or webhook). [Triggering agents](https://multica.ai/docs/triggering-agents)

Every trigger creates a task. Progress streams back to the issue timeline or chat window, and the execution log shows the full run. [Triggering agents](https://multica.ai/docs/triggering-agents) [Tasks](https://multica.ai/docs/tasks)

Chat is the closest thing to a direct request/response surface: a one-to-one conversation that creates a run for each message, with the reply coming back to the same conversation. [Chat](https://multica.ai/docs/chat)

The repo source shows the concrete HTTP endpoints used by the frontend for chat:

```ts
POST /api/chat/sessions
POST /api/chat/sessions/:id/messages
```

Those are visible in the client code used by the web/mobile app. [Chat client source](https://github.com/multica-ai/multica/blob/main/apps/mobile/data/api.ts#L1013-L1066)

That means the public integration shape is request/response at the HTTP layer, but the underlying work still executes as a task. The docs also say task progress is streamed back live, and the repo README calls out WebSocket-powered progress streaming. [Triggering agents](https://multica.ai/docs/triggering-agents) [README](https://raw.githubusercontent.com/multica-ai/multica/main/README.md)

## 4. Authentication

Multica uses two main auth modes:

- browser sessions in an HttpOnly cookie named `multica_auth`,
- personal access tokens (PATs) starting with `mul_` for CLI, daemon, scripts, and API. [Auth tokens](https://multica.ai/docs/auth-tokens)

API requests use `Authorization: Bearer <PAT>`. Workspace-scoped calls also need workspace context, such as `X-Workspace-ID`. [Auth tokens](https://multica.ai/docs/auth-tokens)

The docs also describe temporary run tokens for agents, prefixed `mat_`, created by the server for a specific user/workspace/agent/task and injected into the AI coding tool by the daemon. [Auth tokens](https://multica.ai/docs/auth-tokens)

Self-hosted auth setup adds email verification codes and Google OAuth. The token/session lifetime default is 30 days. [Auth setup](https://multica.ai/docs/auth-setup) [Environment variables](https://multica.ai/docs/environment-variables)

## 5. Tool calls, MCP, and webhooks

The strongest public signal for external tool use is MCP.

The docs say agent configuration can include MCP, and that Multica "passes" configured MCP servers to the tool before a run. [Agents doc](https://multica.ai/docs/agents-create) [Providers matrix](https://multica.ai/docs/providers)

The providers matrix says exactly that: "Multica-managed MCP" means you can define MCP servers in the agent configuration and Multica passes them to the tool before a run. [Providers matrix](https://multica.ai/docs/providers)

That is the documented path for exposing your local HTTP endpoints to an agent. I did not find a public generic `tool` registry or a public agent-level REST endpoint for arbitrary webhooks. What is documented is:

- MCP servers on the agent,
- external integrations,
- and Autopilot webhooks as run triggers, not as agent tools. [Agents doc](https://multica.ai/docs/agents-create) [Autopilots](https://multica.ai/docs/autopilots)

So for `http://localhost:3001/api/tools/*`, the integration route that Multica actually documents is: wrap those endpoints as an MCP server or otherwise make them reachable from the runtime process. The docs do not publicly describe a first-class "HTTP tool" object.

## 6. Code examples found

Agent creation via CLI:

```bash
multica agent create \
  --name "Frontend Reviewer" \
  --runtime-id <runtime-id> \
  --description "Reviews frontend pull requests" \
  --instructions "Read the diff and tests first; post review conclusions only as issue comments."
```

[Create agent doc](https://multica.ai/docs/agents-create)

Auth in scripts:

```bash
export MULTICA_TOKEN='mul_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'

curl https://api.multica.ai/api/me \
  -H "Authorization: Bearer $MULTICA_TOKEN"
```

[Auth tokens](https://multica.ai/docs/auth-tokens)

Chat request/response surfaces in source:

```ts
await api.sendChatMessage(sessionId, content, attachmentIds);
```

and the underlying REST path is `POST /api/chat/sessions/:id/messages`. [Chat client source](https://github.com/multica-ai/multica/blob/main/apps/mobile/data/api.ts#L1013-L1066)

I did not find a public single-file JS/TS/Python example that shows create-agent + call-agent + get-reply end-to-end in one snippet. The public docs split those concerns across agent creation, triggering, chat, and auth pages.

## 7. Pricing, limits, and self-hosting

I did not find a public pricing page in the reachable docs set. The homepage offers "Start free trial" and "Talk to sales", but no public rate card was exposed in the docs pages I could reach. [Homepage](https://multica.ai/)

Publicly documented operational limits that matter for integration:

- agent concurrency default: 6,
- daemon concurrency default: 20,
- queued tasks can wait up to 2 hours,
- auth send-code rate limit: 5/min,
- auth verify rate limit: 20/min,
- browser sessions default to 30 days. [Agents create](https://multica.ai/docs/agents-create) [Tasks](https://multica.ai/docs/tasks) [Environment variables](https://multica.ai/docs/environment-variables) [Auth setup](https://multica.ai/docs/auth-setup)

Self-hosting is first-class. The docs provide a Docker Compose quickstart, and the README says self-hosting can be done via Docker Compose or Helm/Kubernetes. [Self-host quickstart](https://multica.ai/docs/self-host-quickstart) [README](https://raw.githubusercontent.com/multica-ai/multica/main/README.md)

## 8. Relation to known OSS projects

The repo appears custom, not a wrapper around Dify/LangGraph/CrewAI. The backend is Go, the frontend is Next.js, and the runtime model is a local daemon that executes supported agent CLIs. [README](https://raw.githubusercontent.com/multica-ai/multica/main/README.md)

The one explicit standards-based relation I found is that Multica follows the Anthropic Agent Skills open standard for skills import/attachment. [Skills doc](https://multica.ai/docs/skills)

I found no public statement that Multica is built on Dify, LangGraph, n8n, or CrewAI.

## Integration readout for this repo

- Multica agents are likely defined as instructions + runtime + skills + access, so the three personas from `src/agents.ts` can map to separate Multica agents.
- The user-facing interaction is task-based and asynchronous, even though chat feels request/response.
- The frontend can likely talk to Multica over its HTTP API for chat/session creation, while runtime execution happens through Multica's own task queue and WebSocket updates.
- For local tools, the documented path is MCP, not arbitrary inline HTTP tool registration.
- Self-hosting exists, so a local-only deployment path is available if cloud/API constraints are a problem.

## What is still not public

- A fully documented public API reference page for agents/chat beyond the surfaced REST endpoints in the client source.
- A public pricing table.
- A public statement that generic HTTP tool endpoints can be attached directly without MCP.
- A public JS/TS/Python SDK example that shows the full create -> invoke -> reply loop in one place.
