# wayfinder:map — Paperclip 驱动 ai-library 多智能体

## Destination

ai-library 的对话处理由真实的 Paperclip agents 驱动:`POST /api/chat` 内部通过**同步桥接**唤醒对应 Paperclip agent(circulation / reference / librarian,1:1 映射现有三角色),agent 通过 **HTTP API** 调用 borrow / return / search / add 四个工具,回复回传给现有前端(UI 不动)。Paperclip 不可用时保留现有 fallback(本地规则 + 直连 LLM,ADR-0001 可插拔原则)。终点是**可运行的演示**——先通过最小原型验证「heartbeat 对同步聊天」桥接可行,再完成替换。

> ⚠️ **「同步」这一条已被实测推翻(见 [04](issues/04-bridge-prototype.md)),Destination 其余部分仍然有效、待重新定向。**
>
> - **已证伪**:`POST /api/chat` 内**同步等待** agent 完成 —— 一次真实 heartbeat 耗时 **824–1444 秒**,聊天请求不能阻塞十几分钟。这条是硬阻断。
> - **已证伪(限于本形状)**:经 `wakeup` 的 `payload` 传聊天消息 —— payload 只被用来提取 id。
> - **✅ 已实测可行**:`issue.description` 作为消息载体 —— 建单 + 指派即唤醒,agent 真实读到消息并回评论(141–236s)。所以「Paperclip 承载用户文本」这条**成立**,只是路径不是 wakeup 而是 issue。
> - **仍然成立**:1:1 三角色映射、agent 经 HTTP 调工具、保留 fallback、只改后端。
>
> 待定的是**交互形态**(同步 → 异步?),不是整个目的地。异步 issue 式已有实测支撑,见 04 的实现要点。

## Notes

- 领域:ai-library(Express + tsx + node:sqlite,对话为唯一主操作面,见 ADR-0001;现有多智能体架构见 ADR-0003/0004)
- 本 effort 默认规划:产出决策与验证,不直接交付功能
- 每次会话 consult 的技能:`paperclip`(heartbeat/API 契约)、`paperclip-create-agent`(建 agent)、`grilling` + `domain-modeling`(设计决策)、`research`(AFK 调研)
- 已装 CLI:`/opt/homebrew/bin/paperclipai` v2026.428.0;本机当前无 control plane 运行、无 PAPERCLIP_* 环境变量、无配置文件
- 环境事实(后台调研):本地实例用 `paperclipai run` 引导启动,配置在 `.paperclip/config.json`,默认端口 **3100**(非 8000/8080/8787);同步触发路径为 `paperclipai heartbeat run`(POST wakeup + 轮询 events)或 `POST /api/agents/:agentId/heartbeat/invoke`;agent 级模型经 `adapterConfig`(如 codex 的 `command`/`model`/`cwd`),全局 llm 段为 `provider: claude|openai` + `apiKey`;内置 `process`/`http` 两种 adapter 类型可让外部进程/HTTP 执行 agent heartbeat

## Decisions so far

> 以下决策来自制图阶段的命名/广度优先 grilling(均经用户确认),先以 gist 记录;待 research 单子解决后补上指向单子的链接。

- **目的地形态** — 跑通演示为终点,但先做最小原型验证「heartbeat ↔ 同步聊天」桥接可行
- **同步桥接** — 发消息 → 同步等 agent 完成 → 回传回复,前端 UI 不动,不改为异步任务式
- **1:1 映射现有三角色** — circulation/reference/librarian 各对应一个 Paperclip agent,按意图路由唤醒;coordinator+specialist 留作演进
- **工具经 HTTP API 暴露** — ai-library 暴露工具端点,agent 在 heartbeat 里 fetch 调用
- **保留现有 fallback** — Paperclip 不可用时回退本地规则 + 直连 LLM(ADR-0001)
- **只做后端桥接** — 替换 `/api/chat` 内部引擎,前端不动
- **[03 — agent 创建与模型/工具对接](issues/03-agent-creation.md)** — agent 只能经 `POST /api/companies/:companyId/agents` 创建(无 CLI create),人设走 `instructionsBundle`;**全局 llm 段只用于健康检查,agent 的大脑是本地 coding-agent CLI 自己的模型/认证**;`process`/`http` adapter 只是执行器不驱动 AI 循环,应选本地 adapter,其 CLI 自带 shell/fetch 能力,故「agent 调本地 HTTP 工具」只需写进 instructions
- **[01 — 本地实例 bootstrap](issues/01-local-instance-bootstrap.md)** — `paperclipai onboard -y --run` 可**非交互**起实例(或 `paperclipai run` = onboard+doctor+启动,默认自动修复);配置段为 llm/database/logging/server/storage/secrets,默认端口 3100、内嵌 pg 54329、数据目录 `~/.paperclip`;首个身份走 **`paperclipai auth bootstrap-ceo`**(一次性邀请 URL)+ `auth login`/`whoami`,**无 `company create` 命令**,companyId 经 `company list` 取
- **[02 — 同步 heartbeat 触发](issues/02-sync-heartbeat-trigger.md)** — 官方已有同步路径:`POST /api/agents/{id}/wakeup` 拿 runId → 轮询 `GET /api/heartbeat-runs/{runId}/events?afterSeq=n` 到终态,`--timeout-ms` 即超时闸门;**没有阻塞式单端点,必须自己轮询**;服务端代码应直接调 API(而非 spawn CLI),`heartbeat run --debug` 留作手工调试
- **[04 — 桥接原型](issues/04-bridge-prototype.md):同步不可行,但异步机制已实测跑通** — ① **耗时是任务复杂度的函数**:简单只读查询 **141–236s**,复杂协作类 824–1444s;同一 issue 上指派与评论各触发一次 run(实测 2 次共 377s)。分钟级延迟否掉「同步」,但没否掉异步。② `wakeup.payload` 不能传文本(只提取 id),**但 `issue.description` 可以——已实测**:建单(消息写进 description)+ 指派 → agent 真实读到并回了两条评论(1908/1203 字符)。③ **指派本身即唤醒**(`wakeReason: issue_assigned`),不必额外 @评论。④ 产出是长篇 Markdown 工作报告,非聊天口吻。⑤ 探针独立证实现存三个 agent 读的是**另一个仓库** `study/paperclip-library` 的 `data/books.json`(查「人工智能」零命中,而本仓库种子含《深度学习》等),未连本仓库 SQLite 与 `/api/tools/*`
- **adapter 选定 `opencode_local`**(用户决定) — 本机 opencode 已装且全局配置有自定义 provider/baseUrl(`~/.config/opencode/opencode.json`),故 agent 可继承现有 provider 配置。关键字段:`model` **必填**(`provider/model` 格式)、`instructionsFilePath`(前置到 run prompt,人设可走这条)、`cwd`、`variant`(推理档位)、`dangerouslySkipPermissions`(无人值守默认 true);执行为 `opencode run --format json`,**跨 heartbeat 用 `--session` 续接会话**(对多轮聊天有利);adapter 设 `OPENCODE_DISABLE_PROJECT_CONFIG=true` 防止往项目写 config,模型经 `--model` 传入

## Not yet specified

- ~~`model` 填哪个具体值~~ **已解决**:现存 agent 用 `sota/claude-opus-5`,且已有多次 `succeeded` 运行,证明自定义 provider 路由可用
- ~~本地实例的 company/agent 身份细节~~ **已解决**:company `paperclip-library` = `67401df5-acb7-4d55-b35e-22f2d2653c2a`;agent `Loan` / `BookQuery` / `BookAdmin` / `CEO` 均已存在(但 cwd 在另一个仓库)
- ~~同步桥接的超时/降级语义细节~~ **作废**:同步前提已被否(见 04)
- **新增待定:重新定向 Destination** —— 异步 issue 式 / Paperclip 退出聊天路径 / 先窄验机制,三选一(04 单子结尾)
- **新增待定:复用还是另建 agent** —— 现存三个 agent 服务于 `study/paperclip-library` 的 JSON 数据与领域词汇,与本仓库的 `available ⇄ borrowed` 二态模型不同
- 工具端点契约(路径/参数/返回)的精确形状,先由 05-tool-exposure 定大方向
- 演示的验收标准(怎样算「跑通」),待方向重定后收紧

## Out of scope

- 前端 UI 改造(聊天面板/书架布局)——本 effort 只换后端引擎
- 异步任务式改造(消息→任务→轮询)——若原型证明同步不可行,再单开 effort
- 自研 heartbeat 编排运行时——明确不借鉴模式,只用真实 Paperclip
- coordinator+specialist 拓扑——未来演进,不进第一版