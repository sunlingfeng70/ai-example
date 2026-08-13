# Multica 桥:外部智能体平台接管对话执行

对话处理的上游引擎可以整体换成外部多智能体平台 Multica(multica.ai,开源、可自托管):三个本仓库智能体(circulation/reference/librarian)各对应一个 Multica Agent,由本仓库后端 Bridge 负责意图路由与回复回传,现有前端 UI 不动,Multica 不可用时回退本地规则 + 直连 LLM(延续 ADR-0001 可插拔原则)。这与之前探索过的 Paperclip(`.scratch/paperclip-multi-agent/`)是两个不同的产品,该 effort 的调研结论仅作参考,不继续沿用。

## 决定

- **路由在 Bridge,执行在 Multica**:启用 Multica 时,Bridge 先在本地解析意图、按既有路由规则(borrow/return→借阅,search→参考咨询,add/兜底→图书管理员)映射到智能体,再把消息交给对应的 Multica Agent。Multica 侧不做二次路由——Agent 是纯执行器,不决定自己该不该接。
- **走 chat session,不走 issue**:Multica 有直接的对话通道(`POST /api/chat/sessions` + `POST /api/chat/sessions/:id/messages`,请求/响应形态),Bridge 按智能体维护会话——**进程内每个智能体一条**,不是按用户隔离(单用户演示够用;要多用户就得把 key 换成 (用户, 智能体))。不用 issue+指派式(那是 Paperclip 实测跑通的路径,但需要前端渲染 issue 时间线,违背"前端不动")。
- **工具经 instructions 直调,不先上 MCP**:agent 的 instructions 里直接写 `POST http://localhost:3001/api/tools/*` 调用方式——Multica 的 runtime 是在本机 daemon 里执行真实 coding CLI,自带 shell/网络能力。这是比 MCP 更轻的路径;若实测不可靠,再退到 Multica 文档推荐的 MCP 包装。
- **部署双模式**:自托管(Docker Compose,本地演示默认)与云端都支持,Bridge 通过可配置的 baseUrl + `mul_` PAT 访问,两种模式共用同一套代码。
- **回复约束成聊天口吻**:三个 Multica Agent 的 instructions 直接改写自 `src/agents.ts` 的 `agentVoice()`,回复是短句聊天体,可直接进聊天气泡,不做报告式渲染。
- **分两步落地**:先只读探针(search 一个 Agent,验证 bridge + 回复回传 + fallback),再放开全部工具(borrow/return/add)。
- **桥只走只读工具,写操作不过桥**(第一步实测后追加的决定):只有"参考咨询智能体 + `search`"这一组合能交给 Multica,允许清单按 (智能体, 工具) 配对,不是只按工具名判断。消息一旦发出,超时的含义是**结果未知**,不是"没有执行"——远端任务可能几分钟后才落地。此时若本地再执行一次,`add` 会重复加书,`borrow`/`return` 会把"未知"伪装成"本地已成功"。因此 `borrow`/`return`/`add` 留在进程内路径,`changed`/`bookId` 也就照旧由 `executeIntent` 给出,书架高亮不受影响。
- **意图缺失不等于找书**:解析失败(`intent === null`)会兜底路由到图书管理员智能体,而它的远端指令里带 `/api/tools/add`。因此"没解析出意图"必须视为不可过桥,否则一次解析失败就能把原始用户输入送到一个有写能力的远端智能体,再叠加超时回退就成了重复加书。
- **完成判定读 chat session,不读 task message**:`GET /api/tasks/:id/messages` 在任务运行期间**一直返回空数组**,无法区分"还在跑"和"已失败";`GET /api/chat/sessions/:id/messages` 带 `failure_reason` 与 `elapsed_ms`,失败能立刻暴露,不必干等超时。
- **Agent instructions 由 `src/agents.ts` 生成**:三个 Agent 的职责与口吻抽成共享的 `AgentSpec`,本地回复 prompt 与 Multica instructions 都由它渲染;工具 base URL 经 `AI_LIBRARY_TOOL_BASE_URL` 注入,不把端口写死进指令。

## 权衡

- **Multica vs Paperclip**:Paperclip 的同步桥接被实测否决(heartbeat 141–1444s),且 issue 是唯一载体;Multica 有原生 chat 通道,是更贴近"前端不动"的选择。两者都是任务式平台,不选 Paperclip 不是因为它差,而是 Multica 的交互形态与本项目目标直接对齐。
- **chat vs issue**:chat 是唯一不用改前端的路径;代价是失去 issue 时间线/指派/评论这些平台能力——本项目演示不需要它们。
- **instructions 直调 vs MCP**:直调零额外基建、最快验证桥本身;MCP 是 Multica 文档推荐路径,但多一个 MCP server 要写要维护。先用直调,数据说话。
- **后端路由 vs Multica 内部分发**:后端路由保留已验证的 tool→agent 映射(ADR-0003/0004),可预测、可单测;单一 dispatcher agent 更自治但延迟翻倍、难调试。

## 实测结果(第一步)

只读桥已在云端 multica.ai 上真机跑通:`POST /api/chat` 发「想找讲刻意练习的书」,本地解析出 `search` → 映射到参考咨询智能体 → 交给对应 Multica Agent → 它在本机 daemon 里 `curl` 本仓库的 `/api/tools/search` → 回复回传进聊天气泡,整条链路 75s(本地意图路由 2.8s + Multica 执行 68s),LLM 交互记录里 `provider: multica`,并留有 `task_id`。同一时间「借《刻意练习》」仍走本地路径(18s,`provider: openai`,`changed: true`),桥未发起任何 dispatch——写操作不过桥这条约束成立。

关于延迟,需要说清楚一件事:**Paperclip 当初被否决的理由(同步桥太慢)对 Multica 并不成立,但要看是排队还是执行**。实测单次执行 31–75s;而观察到的 424s 那次,其中 369s 是**排队**、真正执行只有 55s——队头是几个卡死的任务。卡死的根因是 Agent 当时挂在 `opencode/mimo-v2.5-free` 这个免费模型上,它不返回,任务最后被 Multica 的 idle watchdog 在 600s 时掐掉(`failure_reason: idle_watchdog`)。换成正常模型后不再复现。结论:桥的可用性取决于所选模型是否健康,超时默认 150s(`MULTICA_TIMEOUT_MS` 可调,非法值退回默认而不是变成无限等待),每个请求都带 `AbortSignal`,超时即按 ADR-0001 回退。

## 后果

- `src/server.ts` 新增 Bridge 层:拦截 `POST /api/chat`,Multica 不可用时按 ADR-0001 原样回退。Bridge 是**进程级单例**,否则每条消息都会新建一个 Multica chat session,丢掉会话连续性。
- 配置全部经环境变量:`MULTICA_TOKEN`/`MULTICA_WORKSPACE_ID`/`MULTICA_SERVER_URL`(缺省沿用 `~/.multica/config.json`,即 Multica CLI 自己的凭据),Agent 映射用 `MULTICA_AGENT_REFERENCE` 等;未配置即视为未启用 Bridge。
- LLM 交互日志(ADR-0005)记录 Multica 路径的往返(消息→任务→回复),保持"每条回复为什么长这样"可复盘。需要留意:本地那段意图路由是**真实**的模型往返,而 Multica 那一段是**合成**记录——`systemPrompt` 位置放的是"哪个智能体 + `task_id`"这类元信息,不是远端 agent 真正用的指令原文。要完全逐字复盘远端执行,得去 Multica 的任务日志看。
- 「先找再借」这类以状态变更收尾的消息(`detectFindThenLend`)即使意图看起来可桥接,也留在本地,避免语义漂移成两条不同行为。
- Multica Agent 创建(`multica agent create`)需要先有 runtime;演示实例默认自托管,云端经配置切换。

## 仍然阻塞的部分(第二步)

放开 `borrow`/`return`/`add` 之前,需要先解决"**写操作凭据**(mutation receipt)"问题:Bridge 必须能确认远端到底有没有执行、改了哪本书,超时后能不能安全重试。可行方向是让 `/api/tools/*` 按任务关联记录本次真实执行结果(`ok`/`changed`/`bookId`),Bridge 在任务完成后按 key 读回——信息来自真实工具执行,而不是解析 Agent 的话(那等于信模型自称,违背"绝不能在没执行时声称执行了")。在此之前,写路径不接入主路径。
