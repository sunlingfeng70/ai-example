# 04 — 最小桥接原型:一个 agent 驱动一次聊天

**Type:** prototype
**Status:** resolved(结论:同步桥接不可行,需改设计)
**Blocked by:** 01, 02, 03(全部 resolved,已解除阻塞)

## Question

三个 research 单子(01 本地实例、02 同步触发、03 agent 创建/工具对接)给出确切方法后,搭一个最小原型验证「heartbeat ↔ 同步聊天」桥接可行:

- 本地跑起 Paperclip control plane + company
- 为某**一个**角色(建议 reference,纯查询无副作用)建一个 Paperclip agent
- ai-library 侧加一个最小工具端点(如 `POST /api/tools/search`),供 agent 在 heartbeat 里 fetch 调用
- 在 ai-library 服务端加一条可切换路径:某条测试消息经「唤醒 Paperclip agent → 同步等它完成 → 把回复返回」处理,其余沿用现有逻辑
- 前端不动,用 curl 验证整条链路,并确认 fallback(control plane 不可用)时仍走本地规则

成功后把「桥接可行 + 关键教训(同步等待时长、认证、超时处理)」作为 Answer 记录;失败则记录在哪一步断了、卡在什么机制上。

## Answer

**结论:同步桥接不可行。** 未写任何 ai-example 代码——继续按原设计写下去只会产出一个跑不起来的演示。两条阻断都由**本机运行中的实例实测**得出(control plane 已在 3100 运行,非纸面推演)。

### 环境实况:比单子记录的进度更靠前

- control plane 已跑:`GET /api/health` → `{"status":"ok","version":"2026.428.0","deploymentMode":"local_trusted","authReady":true,"bootstrapStatus":"ready"}`,内嵌 pg 在 54329
- 身份已就绪:`auth whoami` → `local-board`,`isInstanceAdmin: true`(01 遗留的「company 在哪步产生」已自然解决)
- **三个角色 agent 已存在**于 company `paperclip-library`(`67401df5-acb7-4d55-b35e-22f2d2653c2a`):`Loan`(借阅)、`BookQuery`(查询)、`BookAdmin`(管理),另有 `CEO`。即 03 的「建三个 agent」实际已完成
- `BookQuery` 配置证实了 map 的 adapter 决策:`adapterType: opencode_local`、`model: "sota/claude-opus-5"`、`instructionsBundleMode: managed`、`runtimeConfig.heartbeat: { enabled: false, wakeOnDemand: true }`
- **map 的「遗留待确认:`--model` 能否路由到自定义 provider」已被现实回答**:`sota/claude-opus-5` 已配置且真实跑通过(见下方 956s/1444s 的 `succeeded` 运行)

### 阻断一:心跳耗时 14–24 分钟,同步聊天不可能

`GET /api/companies/{companyId}/heartbeat-runs` 实测已完成运行:

| status | 耗时 | exitCode |
| --- | --- | --- |
| succeeded | **956s**(约 16 分钟) | 0 |
| succeeded | **1444s**(约 24 分钟) | 0 |
| succeeded | **824s**(约 14 分钟) | 0 |
| cancelled | 310s | — |

另有两条在观测时仍 `running`(已跑 6 分钟、19 分钟未结束)。

**修正(实测本单自己的探针后)**:我自己发起的那轮简单只读查询快得多——**236s 与 141s**(见下文「待验证的替代载体」)。所以耗时是**任务复杂度的函数**,不是恒定 15 分钟:

| 任务类型 | 实测耗时 |
| --- | --- |
| 简单只读检索(本单探针) | **141–236s**(2–4 分钟) |
| 复杂写入/协作类(历史运行) | 824–1444s(14–24 分钟) |

**但结论不变:同步聊天仍不可行。** 即便取最快的 141s,一个 HTTP 聊天请求阻塞 2 分半也远超可接受范围(现有直连 LLM 路径是秒级)。而且**同一条 issue 上会产生多次 run**(指派唤醒一次、评论唤醒又一次,本单实测 2 次共 377s),等待时间不是单次成本。02 单子遗留的「一次真实 heartbeat 耗时」至此有了答案:**量级是分钟,不是秒**,故同步方案被否——但被否的理由是「分钟级延迟」,不是原先以为的「必定十几分钟」。

### 阻断二(限于本形状):`wakeup` 这条路没有传聊天消息的通道

> **界定清楚,避免过度声明**:本节证明的是「**经 `wakeup` 的 `payload` 把聊天文本送进 prompt**」这条路不通,**不是**「Paperclip 无法承载用户文本」。`issue.description` 作为消息载体仍是**未验证**的可能路径(见本单「待验证的替代载体」一节)。两条阻断的强度不同:阻断一(耗时)是硬阻断,与载体无关;阻断二只否掉一种接法。

`POST /api/agents/:id/wakeup` 确实接受 `payload`(`wakeAgentSchema`,`shared/dist/validators/agent.js:80-87`:`payload: z.record(z.unknown()).optional().nullable()`),但 **payload 只被用来提取 id,不是自由文本**。`services/heartbeat.js:952-1128` 只从中读:

```js
readNonEmptyString(payload?.taskKey) ?? readNonEmptyString(payload?.taskId) ?? readNonEmptyString(payload?.issueId)
// 另有 payload?.commentId、payload?.resumeFromRunId
```

prompt 的装配也不含消息字段(`adapter-opencode-local/dist/server/execute.js:280-302`),模板变量只有:

```js
const templateData = { agentId, companyId, runId, company, agent, run, context };
const prompt = joinPromptSections([instructionsPrefix, renderedBootstrapPrompt, wakePrompt, sessionHandoffNote, renderedPrompt]);
```

### 真实机制:issue + comment,产出是工作报告不是聊天回复

实测一条真实运行的 `contextSnapshot`:

```json
{ "issueId": "569cf88d-…", "taskId": "569cf88d-…", "commentId": "19f85b8f-…",
  "wakeCommentId": "19f85b8f-…", "wakeReason": "issue_comment_mentioned" }
```

完整闭环(全部实测):

1. **输入** = 一条 **issue** 的 `description`(实例上真实存在:`[归还] 登记 L002 归还——李四归还《活着》(B004)`,`status: blocked`,经 `assigneeAgentId` 指派)
2. **唤醒** = 在 issue 上**评论并 @ 该 agent**(`wakeReason: issue_comment_mentioned`)
3. **输出** = agent **POST 一条 comment** 回来(`GET /api/issues/{id}/comments` 实测 2 条,长 5292 / 2182 字符,带 `createdByRunId`),另有 `resultJson.summary` 存叙事式工作日志

产出形态是**工作报告**(「本次心跳零写入」「L002 的 returnDate 仍是 null,所以我没有登记」),不是能直接塞进聊天气泡的一句回复。

### 附带发现:现有 agent 指向另一个仓库

三个 agent 的 `adapterConfig.cwd` 是 `/Users/tao/Documents/study/paperclip-library` —— **另一个独立 git 仓库**,自带 `data/books.json`(约 30 本)与 `data/loans.json`,其 git log 显示 5 条流程已在 `sota/claude-opus-5` 下验证通过。它们的 instructions 写的是「读 `data/books.json`……在评论里回复,把 issue 标记完成」。

**它们没有连到本仓库的 SQLite Catalog,也没有连到 `http://localhost:3001/api/tools/*`** —— 03 单子草拟的「在 instructions 里告诉它 fetch 本地工具端点」这条路在现存 agent 上并未落地。两个项目的领域词汇也不同(那边 `Inventory` 是可借数量、有 `Patron`/`Loan record`;本仓库只有 `available ⇄ borrowed` 二态)。

### 断在哪一步

按单子的验证清单:第 1 步(起实例)**已过**、第 2 步(建 agent)**已过且早已存在**;断在第 4 步——「唤醒 → 同步等 → 回传回复」这条路径本身不存在:既没有传入消息的字段,也没有能在聊天时限内返回的运行时。第 3、5 步(工具端点 + curl 验证)因此未做。

### 待验证的替代载体:`issue.description` —— **已实测,可行**

评审指出阻断二的原始表述过宽,故补做了这项实测(用只读的 `BookQuery`,其 instructions 明令禁止写入,故安全)。

**`createIssueBaseSchema`(`shared/dist/validators/issue.js:303-336`)确认 `description` 是自由多行文本**:

```js
title: z.string().min(1),
description: multilineTextSchema.optional().nullable(),
assigneeAgentId: z.string().uuid().optional().nullable(),
```

实跑一轮:

1. `POST /api/companies/{companyId}/issues` —— 把聊天消息原文写进 `description`,`assigneeAgentId` 指向 `BookQuery`,带 `idempotencyKey` 防重
   → 创建成功,issue `541cb676-9de4-4e7f-aa58-93f8b7db7f8f`,description 原文完整保留
2. `POST /api/issues/{issueId}/comments`(`addIssueCommentSchema`:`body` 为必填多行文本)→ `http=201`
3. `GET /api/companies/{id}/heartbeat-runs?agentId=…` → **确实产生了 run**,`contextSnapshot.issueId = 541cb676`、`status: running`

4. 轮询到终态并读取评论 —— **整条链路真的跑通了**:

| run | wakeReason | 耗时 | status |
| --- | --- | --- | --- |
| 第 1 次 | `issue_assigned` | **236s** | succeeded |
| 第 2 次 | `issue_commented` | **141s** | succeeded |

agent 回了**两条**评论(1908 / 1203 字符),内容是针对我写在 `description` 里那句「有没有讲人工智能的书」的真实检索结果:

> ## 查询结果:没有讲人工智能的书
> 已只读检索 `data/books.json`(31 条记录,其中活跃 30 条)……分类维度:现有 9 个分类为 传记、历史、哲学、当代文学、心理学、文学、科幻、经济、计算机 —— 没有「人工智能」分类……书名/作者维度:用 `人工智能 / AI / 机器学习 / 深度学习 / …` 逐一匹配,零命中。

**这同时证实了两件事**:载体可行(agent 确实读到并回应了 `description` 里的消息),以及**它读的是 `study/paperclip-library` 的 `data/books.json`**(31 条、9 个分类),**不是本仓库的 SQLite 书目**(本仓库种子有《智能时代》《深度学习》等 AI 书,若查的是本仓库数据不会零命中)。上文「附带发现」由此得到独立印证。

**结论:`issue.description` 可以作为聊天消息的载体 —— 阻断二不成立于这条路径。** 因此:

- **阻断二被限缩**:只否掉「经 `wakeup.payload` 传文本」,不否掉「经 issue 传文本」
- **唯一的硬阻断是耗时**(824–1444 秒),它与载体无关
- **附带发现**:本次 run 的 `wakeReason` 是 **`issue_assigned`**(起于 00:50:02),**早于**我的评论(00:50:22)——即**指派本身就会唤醒 agent**,不必额外 @评论。这比 03/02 单子记录的「评论 @ 唤醒」更简单,是桥接实现的有用简化。另见历史 run 的 `issue_reopened_via_comment`,说明唤醒原因是一族而非一种。

### 下一步的三个选项(需用户定夺)

~~3. 先窄验一次机制~~ —— **已在本单完成**(见上「待验证的替代载体」),机制确认可行,耗时 141–236s。剩下两个方向:

1. **改异步 issue 式(推荐)**:`/api/chat` 建 issue(消息写进 `description`)+ 指派 agent,立即返回 pending 标识;前端轮询 `GET /api/issues/{id}/comments` 取 agent 回复。机制已实测跑通,唯一代价是推翻 map 的「同步」与「UI 不动」两条决策——前端需要加轮询与 pending 态。
2. **保留现有 fallback 作为演示主路**,Paperclip 只做离线/非交互工作,不进聊天路径。UI 完全不动,但「对话由真实 Paperclip agents 驱动」这个 Destination 就没达成。

实现要点(已由探针确认,可直接复用):

- 建单:`POST /api/companies/{companyId}/issues`,`{ title, description, status:"todo", assigneeAgentId, idempotencyKey }`——`idempotencyKey` 天然适合按聊天消息去重
- **指派即唤醒**,无需额外发评论(`wakeReason: issue_assigned`);发评论会**再**触发一次 run,做异步 UI 时要避免重复唤醒
- 取回复:`GET /api/issues/{issueId}/comments`,认作答复的是 `authorAgentId` 非空且 `createdByRunId` 匹配的那条
- 回复是**长篇工作报告**(1200–1900 字符的 Markdown),不是聊天口吻的一两句话;要么改 instructions 收紧输出格式,要么在前端按报告形态渲染

### 若选方向 1,仍需解决的两件事

- **数据源分裂**:现存 agent 读的是 `study/paperclip-library` 的 `data/books.json`(探针已证实)。要驱动**本仓库**的书目,得改 agent 的 `cwd` + instructions 指向本仓库并经 `/api/tools/*` 操作 SQLite,或在本仓库另建三个 agent
- **回复形态**:需在 instructions 里约束成简短对话体,否则聊天气泡里会出现整篇报告

### 需要回填 map 的修订

- `Destination` 的「同步桥接」不成立,须改写(异步 issue 式,或 Paperclip 退出聊天路径)
- 「1:1 映射现有三角色」已由现存 agent 实现,但落在**另一个仓库**、另一套数据源上——需决定是复用它们还是在本仓库另建
- 「工具经 HTTP API 暴露」在现存 agent 上未落地,仍是待建工作
- `Not yet specified` 的「同步桥接超时/降级语义」应作废——前提已被否