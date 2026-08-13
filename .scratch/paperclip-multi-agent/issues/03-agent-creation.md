# 03 — agent 创建与模型/工具对接

**Type:** research
**Status:** resolved

## Question

要为 ai-library 的三角色(circulation/reference/librarian)各建一个 Paperclip agent,需要弄清 agent 的创建与配置细节:

1. **创建 agent**:`POST /api/companies/:companyId/agents` 或 CLI 的确切请求字段(`adapterType`、`adapterConfig`、`name`、`instructions`/`instructionsFilePath`、`userId` 等)?agent 的「人设/分工指令」写在哪(instructions-path?)。
2. **模型配置**:全局 `llm` 段(`provider: claude|openai` + `apiKey`)与 agent 级 `adapterConfig`(如 codex 的 `command`/`model`/`cwd`)是什么关系?我们想让 agent 用现有 ai-library 的 OpenAIConfig(claude-opus-5,聚合网关 baseUrl),能指定任意 OpenAI 兼容端点吗,还是被限制在 claude/openai 两家?
3. **adapter 类型选型**:内置 `process` 和 `http` 两种 adapter 是干什么的(外部进程/HTTP 执行 agent heartbeat?)——它们能不能把 agent 的 heartbeat「接到」ai-library 这个进程?除了它们,本地还有哪些 adapter(claude-local/codex-local 等),哪个最适合这个场景(agent 需要能 fetch 本地 HTTP 工具端点)?
4. **agent 调外部工具**:一个 Paperclip agent 在 heartbeat 里如何调用外部 HTTP API(比如 ai-library 的 `http://localhost:3001/api/tools/borrow`)?是通过 adapter 的能力、company skills、还是它自己写 fetch?有没有现成模式(runtime services / workspaceCommands)?

产出:三个 agent 各一份可执行的创建配置草案(JSON/CLI 命令 + instructions 要点),以及「哪个 adapter 让 agent 能调本地 HTTP」的明确结论。

## Answer

> 来源:`/opt/homebrew/lib/node_modules/paperclipai` 下的 `@paperclipai/server`(dist 为逐文件编译,非 bundle)、`@paperclipai/shared`、`@paperclipai/adapter-*` 包,以及 CLI `dist/index.js`。调研由 background agent 完成,结论在此汇总。

### 1. 创建 agent 的字段

**没有 `paperclipai agent create` CLI 子命令**——`paperclipai agent` 只有 `list` / `get` / `local-cli`。创建 agent 只能走 API(或 Web UI):

`POST /api/companies/:companyId/agents`,body 由 `@paperclipai/shared` 的 `createAgentSchema` 校验(route 在 `server/dist/routes/agents.js` ≈1302 行):

| 字段 | 说明 |
| --- | --- |
| `name` | **必填** |
| `role` | 默认 `"general"`,取值来自 `AGENT_ROLES` |
| `adapterType` | **必填**,取值来自 `agentAdapterTypeSchema` |
| `adapterConfig` | record,默认 `{}`——adapter 专属配置(model/command/cwd 等) |
| `instructionsBundle` | `{ entryFile, files }`——**agent 的人设/分工指令写在这里** |
| `title` / `icon` / `reportsTo` / `capabilities` / `desiredSkills` | 可选,组织与技能 |
| `runtimeConfig` / `defaultEnvironmentId` / `budgetMonthlyCents` / `permissions` / `metadata` | 可选 |

**没有顶层 `instructions` 字符串字段**。人设有两条路:`instructionsBundle`(受管指令,entryFile + files map),或 adapter 支持时用 `adapterConfig.instructionsFilePath` 指向文件。相关端点:`POST /agents/:id/instructions-bundle/file`、`PATCH /agents/:id/instructions-bundle`、`PATCH /api/agents/:agentId/instructions-path`。创建时服务端会跑 `applyCreateDefaultsByAdapterType` 与 `materializeDefaultInstructionsBundleForNewAgent` 补默认值。

### 2. 模型配置:全局 llm 段 ≠ agent 的模型(重要)

全局配置里的 llm 段极简:

```js
llmConfigSchema = z.object({ provider: z.enum(["claude", "openai"]), apiKey: z.string().optional() })
```

它只被**健康检查**(`doctor` 的 llm-check)消费:`claude` → 打 `https://api.anthropic.com/v1/messages`(`x-api-key` 头,模型 `claude-sonnet-4-5-20250929`);`openai` → 打 `https://api.openai.com/v1/models`(Bearer)。**它不是 agent 干活时用的模型。**

agent 真正的模型来自 `adapterConfig.model` + **底层 CLI 自己的认证与配置**。以 `codex_local` 为例,`adapterConfig` 有 `command`(默认 `"codex"`)、`model`、`cwd`、`instructionsFilePath`、`promptTemplate`、`env`;执行时拼 `codex exec` 参数、prompt 走 stdin、同步 workspace 与 `CODEX_HOME`,并把 paperclip runtime skills 注入 codex 的 skills 目录。可选模型可查 `GET /api/companies/:companyId/adapters/:adapterType/models`。

**对我们的影响**:ai-library 现在用的聚合网关(baseUrl `sotamodel.net` + `claude-opus-5`)**不会**自动成为 Paperclip agent 的大脑。agent 的大脑是本机装的那个 coding-agent CLI,用它自己的 key/模型配置。想让 agent 走同一个网关,得在那个 CLI 的配置里设(而不是在 Paperclip 里设)。

### 3. adapter 选型结论

内置类型枚举:`claude_local`、`codex_local`、`opencode_local`、`pi_local`、`cursor`、`gemini_local`、`openclaw_gateway`、`hermes_local`、`process`、`http`。

**`process` 和 `http` 不适合本场景**——它们只是「heartbeat 执行器」,不驱动真实 AI 循环:

- `process`:`spawnChildProcess` 跑一条命令(`command`/`args`/`cwd`/`env`),把 stdout/stderr 收成 `resultJson`
- `http`:对某个 URL 做一次 fetch(默认 POST),body 为 `{...payloadTemplate, agentId, runId, context}`,返回 exitCode 0、不捕获输出

两者都没有模型、没有工具循环——它们是通用执行器,把「怎么思考」完全外包给你自己写的进程/服务。

**推荐用本地 adapter**(`claude_local` / `codex_local` / `opencode_local` 之一,取决于本机装了哪个 CLI):agent 的思考发生在那个 CLI 里,而这些 CLI **本身就有 bash/fetch 能力**——这正是「agent 能调本地 HTTP 工具」的答案。

### 4. agent 调外部 HTTP 工具的模式

不需要特殊机制:选本地 adapter 后,agent 的 CLI 有 shell/网络能力,**在 instructions 里告诉它调 `http://localhost:3001/api/tools/...` 就行**(curl 或 fetch)。这比 `http` adapter 更合适——`http` adapter 是「让外部 HTTP 服务代替 agent 思考」,方向正好相反。

### 三个 agent 的创建配置草案

以 `codex_local` 为例(换成本机实际装的 CLI 对应 adapter),`POST /api/companies/{companyId}/agents`:

```json
{
  "name": "circulation",
  "role": "general",
  "title": "借阅台",
  "adapterType": "codex_local",
  "adapterConfig": { "command": "codex", "model": "<从 adapters/:type/models 选>", "cwd": "/Users/tao/Documents/study/ai-example" },
  "instructionsBundle": {
    "entryFile": "AGENTS.md",
    "files": { "AGENTS.md": "你是图书馆借阅台工作人员,只负责借书和还书。\n借书:POST http://localhost:3001/api/tools/borrow {\"title\":\"书名\"}\n还书:POST http://localhost:3001/api/tools/return {\"title\":\"书名\"}\n回复简短干练,只说办理结果加一句提醒,不寒暄、不列举书架。" }
  }
}
```

`reference`(查询,`search` 工具)与 `librarian`(加书 + 闲聊,`add` 工具)同构,只换 `name`/`title`/instructions 正文与允许调用的端点——人设正文可直接改写自 `src/agents.ts` 的 `agentVoice()` 三段 prompt。

### 遗留待确认

「能否让 agent 走任意 OpenAI 兼容端点(我们的聚合网关)」这一问**未完全确认**:答案取决于所选 CLI 自身是否支持自定义 baseUrl,不是 Paperclip 的配置项。已作为 fog 记入 map,待选定 adapter 后验证。