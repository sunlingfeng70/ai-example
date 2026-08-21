# 📚 AI 图书馆 (ai-library)

一个 AI 原生的图书借阅系统。它的主操作界面是**自然语言**——借书、还书、加书、找书都靠对话完成,而不是填表单点按钮。

这个项目想说明的事情很简单:传统管理系统里那些增删改查的表单,可以被"意图理解 + 语义检索"整体替换掉。业务逻辑本身没有变,变的是人和系统之间的接口。

```
你:  有没有讲人工智能的书
AI:  为你找到 4 本相关书籍:
     1.《智能时代》吴军(在馆)
     2.《深度学习》伊恩·古德费洛等(在馆)
     3.《未来简史》尤瓦尔·赫拉利(在馆)
     4.《人类简史》尤瓦尔·赫拉利(在馆)

你:  借《深度学习》
AI:  已帮你借出《深度学习》,记得按时归还。   ← 右侧书架实时高亮这本书
```

## 快速开始

需要 **Node.js ≥ 22.5**(用到了内置的 `node:sqlite`,无需额外数据库依赖)。

```bash
npm install
npm run dev          # 开发模式,文件改动自动重启
# 打开 http://localhost:3100
```

首次启动会自动把种子书目(20 本)写入 `data/library.db`,之后重启数据保留。端口固定 3100(`npm run dev` 与 `npm start` 都写在 npm 脚本里)。

其他脚本:

| 命令 | 作用 |
| --- | --- |
| `npm start` | 生产模式启动 |
| `npm test` | 跑单元测试(vitest) |
| `npm run typecheck` | TypeScript 类型检查 |

用到的环境变量:`PORT`、`AI_LIBRARY_DB_PATH`(数据库路径,默认 `data/library.db`),以及下面两节的 LLM 与 Multica 配置。

## 接上真实模型(可选)

不配任何配置时,系统用**本地规则**解析意图、生成回复,功能完整、离线可用。配上模型 key 后,LLM 接管整个对话处理:它理解用户需求、把意图路由到工具,并根据工具执行结果**生成自然语言回复**——借书成功的回应、找不到书时的措辞,都由模型说了算。业务层代码一行都不用改。

**方式一:配置文件(推荐)** — 复制模板后填写:

```bash
cp llm.config.example.json llm.config.json   # llm.config.json 已被 gitignore,不会提交 key
```

```json
{
  "apiKey": "sk-xxx",
  "baseUrl": "https://api.openai.com/v1",
  "model": "gpt-4o-mini"
}
```

`baseUrl` 支持任意 OpenAI 兼容端点;`apiKey` 留空则走本地规则。配置文件损坏或缺失时,程序打印一行警告并回退到默认/环境变量。

**方式二:环境变量**(优先级高于配置文件):

```bash
export LLM_API_KEY=sk-xxx
export LLM_BASE_URL=https://api.openai.com/v1   # 可选,支持任意 OpenAI 兼容端点
export LLM_MODEL=gpt-4o-mini                    # 可选
npm run dev
```

优先级固定为:**环境变量 > 配置文件 > 内置默认值**。

模型请求失败、返回非 200、或输出解析不出工具决策时,会打印一行 `[llm] falling back to local rules: ...` 并自动降级回本地规则,不会让对话中断。`GET /api/status` 可以查当前是否走的是真实模型。

## 它能做什么

四个工具,对应四种说法:

- **借书** — 「借百年孤独」「帮我借一下活着」
- **还书** — 「还百年孤独」「归还局外人」
- **加书** — 「加一本《局外人》,作者加缪,简介是讲荒诞主义的」(书名、作者、简介都要有,否则会追问)
- **找书** — 「推荐讲认知心理学的书」「有没有讲人工智能的书」

书的状态只有 `available` ⇄ `borrowed` 两种,没有预约、没有逾期。这是刻意的:范围就是简单借阅。

## 三个智能体

AI 层不是一个大模型包打天下,而是按**权限**拆成三个职责边界清晰的智能体。定义在 `src/agents.ts`,每个智能体有自己的上下文和口吻:

| 智能体 | 负责 | 拿到的上下文 | 口吻 |
| --- | --- | --- | --- |
| 借阅智能体 Circulation | `borrow` / `return` | 精简书架(书名 + 状态) | 借阅台工作人员,简短干练 |
| 参考咨询智能体 Reference | `search` | 完整书目(含简介与标签) | 参考咨询馆员,亲切精炼 |
| 图书管理员智能体 Librarian | `add` 及一切兜底 | 完整书目 | 图书管理员,亲切详尽 |

划分依据是"谁有权做什么":改状态的不碰书目,查书架的不改状态。

关键一点:**智能体不是模型选的**。模型(若配置)只输出一个工具决策,再由固定的路由规则映射到智能体——`borrow`/`return`→借阅,`search`→参考咨询,`add`/兜底→图书管理员。所以无论走真实模型还是本地规则,职责划分完全一致,也可单测。跨职责的串联("找完再借")由路由层代码编排,智能体之间不直接对话。

## 可观测性

三处留痕,都不需要额外配置:

- **LLM 交互日志** — 主页面底部可展开的日志面板,每个回复气泡下也能单独展开"查看 LLM 交互"。记录一条消息触发的完整往返:系统提示全文、模型原始输出、解析出的工具决策、映射到哪个智能体、以及降级原因。检索类查询还会记下**命中的书目**(书名、作者、状态),所以复盘时能看到这条查询到底返回了什么,而不只是那句自然语言回复;空数组表示查了但没命中,字段缺失表示这个工具不做检索。存在 SQLite 的 `llm_logs` 表里,保留最近 200 条。没配模型时也记一条 `provider: local` 的占位记录,链路不断。查询端点是 `GET /api/llm-logs?limit=N`。
- **Catalog Overview** — `/admin.html`,全屏表格视图,展示完整书目的书名/状态/作者/创建时间,加上总数、在馆、已借出、借出率四个统计。支持筛选、多列排序、书名与作者搜索。它是只读的,状态变更仍然只能通过对话完成。主页面书架标题行有"📊 总览"入口。
- **访问日志** — 每个 HTTP 请求写一行到 `logs/access-YYYY-MM-DD.log`(时区固定 Asia/Shanghai),同时打到 stdout。`logs/` 已被 gitignore。

## 接入 Multica(可选)

对话执行可以整体交给外部多智能体平台 [Multica](https://multica.ai)——三个智能体各对应一个 Multica Agent,由后端的 Bridge 层负责意图路由和回复回传,前端不动。未配置时这条路径完全不启用。

```bash
export MULTICA_TOKEN=mul_xxx
export MULTICA_WORKSPACE_ID=xxx
export MULTICA_SERVER_URL=https://api.multica.ai   # 可选,自托管时改这里
export MULTICA_AGENT_REFERENCE=<agent-id>          # 按智能体分别映射
export MULTICA_TIMEOUT_MS=150000                   # 可选,非法值退回默认
```

缺省会沿用 Multica CLI 自己的凭据(`~/.multica/config.json`),不用配第二遍。

有一条硬约束:**只有只读工具过桥**。目前允许的组合只有"参考咨询智能体 + `search`";`borrow`、`return`、`add` 以及意图解析失败的兜底路径都留在进程内。原因是消息一旦发出,超时的含义是**结果未知**而不是"没有执行"——此时本地再执行一次,`add` 会重复加书,`borrow`/`return` 会把"未知"伪装成"本地已成功"。放开写操作需要先解决写操作凭据问题,细节见 ADR-0006。

## 代码结构

```
src/
  server.ts       Express 路由、请求日志、Chat 回放与 HTTP API 组合
  chat.ts         对话编排:解析意图 → 执行工具 → 组装回复
  tools.ts        Tool Surface 的输入校验、书名匹配与幂等回放
  db.ts           SQLite 持久化、借还状态机与 request ID 存储
  interpreter.ts  本地规则意图解析(无 key 时的兜底)
  llm.ts          OpenAI 兼容的 LLM provider,负责意图路由
  llm-log.ts      LLM 与 Multica 调用留痕
  multica.ts      外部 Multica Agent 的 Bridge
  agents.ts       circulation/reference/librarian 三个 Agent 的职责与口吻
  search.ts       语义检索(当前为关键词打分实现,预留 embedding 接口)
  request-id.ts   requestId 格式校验(1-128 位 ASCII)
  catalog.ts      种子书目
public/           Web 前端、Catalog Overview、OpenAPI JSON 与 Swagger UI
agent-harness/    CLI-Anything Python harness、Agent SKILL 与黑盒测试
docs/adr/         架构决策记录
docs/agents/      Agent 工作约定(issue 跟踪、分类标签、领域文档)
```

测试与它们测的模块同目录并列(`*.test.ts`),共 110 个用例。

HTTP API:

| 端点 / 页面 | 说明 |
| --- | --- |
| `GET /api/books` | 列出完整 Catalog |
| `GET /api/status` | 查询 LLM 是否已配置 |
| `GET /api/llm-logs` | 查询 LLM 与 Multica 的交互记录 |
| `GET /api/openapi.json` | 获取 OpenAPI 3.1 规范 |
| `GET /api-docs.html` | 打开 Swagger UI 文档页 |
| `GET /admin.html` | 打开只读 Catalog Overview 页面 |
| `POST /api/tools/search` | 按主题或关键词搜索 Book |
| `POST /api/tools/borrow` | 借出 Book;可传 `exactTitle` 与 `requestId` |
| `POST /api/tools/return` | 归还 Book;可传 `exactTitle` 与 `requestId` |
| `POST /api/tools/add` | 加入 Book;可传 `requestId` |
| `POST /api/chat` | 发送自然语言消息;可传 `requestId` 以安全回放已完成请求 |

一条消息的完整路径:`POST /api/chat` → `resolveIntent`(LLM 优先,失败退回本地规则)→ 按工具映射到对应 Agent → 必要时通过 Multica Bridge 执行,否则在进程内执行工具 → 记录 LLM/Bridge 留痕 → 返回回复、状态变更和 `logId`。带相同 `requestId` 的已完成 Chat 请求会直接回放首次终态结果,不重复执行工具或调用模型。

`search.ts` 里的 `makeSearcher` 是给真实 embedding 检索留的插槽,目前恒定返回关键词打分器。

## Agent CLI

除了 Web 聊天界面,仓库还提供一个符合 CLI-Anything 形态的 Python harness:`cli-anything-ai-library`。它是运行中 Express 服务的 HTTP 客户,不会直接读取 SQLite,也不会启动 Node 服务。它适合外部 Agent 用稳定命令调用 Catalog,而 Web、Multica 与 CLI 共用同一套服务端业务规则。

它是一个独立的 Python 包(`agent-harness/pyproject.toml`),与 Node 项目完全分离,分三层:

```
agent-harness/cli_anything/ai_library/
  ai_library_cli.py            Click 命令层:参数解析、JSON 信封输出、退出码
  utils/ai_library_backend.py  AiLibraryBackend:HTTP 调用、requestId 生成、错误分类
  SKILL.md                     给 Agent 读的契约文档
```

需要 **Python ≥ 3.10**。开发环境可用 editable 安装:

```bash
python3.12 -m pip install -e './agent-harness[test]'
# 或使用 uv 避免修改系统 Python
uv run --project agent-harness --extra test cli-anything-ai-library --help
```

先启动服务,再调用命令:

```bash
npm start

cli-anything-ai-library search "认知心理学"
cli-anything-ai-library borrow "百年孤独"
cli-anything-ai-library return "百年孤独"
cli-anything-ai-library add \
  --title "局外人" \
  --author "加缪" \
  --description "荒诞主义小说"
cli-anything-ai-library chat "推荐一本讲认知心理学的书"
```

CLI 的服务地址优先级是:`--base-url` > `AI_LIBRARY_URL` > `http://127.0.0.1:3100`。例如连接另一个本地端口:

```bash
cli-anything-ai-library --base-url http://127.0.0.1:3200 search "人工智能"
```

### Agent 调用契约

- 默认输出为单个 JSON 信封;`--human` 时只输出服务端自然语言 message。
- 成功退出码为 `0`;明确的业务/参数失败为 `2`;服务不可达、超时或协议错误为 `3`。
- `borrow`、`return`、`add`、`chat` 会自动生成 `requestId`,也可显式传入 `--request-id`。用相同 ID 重发相同请求会返回首次终态结果并带 `replayed: true`;同一 ID 携带不同请求会得到 `REQUEST_ID_CONFLICT`。
- `borrow` 与 `return` 只接受完整 Book 标题,避免部分标题误操作。对模糊需求先用 `search` 或 `chat`。
- CLI 不会自动重试写操作。遇到退出码 `3` 时,调用方应在确认需要重试后使用相同 `--request-id` 重放。

详细的 Agent 使用指引见 [`agent-harness/cli_anything/ai_library/SKILL.md`](agent-harness/cli_anything/ai_library/SKILL.md)——那是给 Agent 读的契约原文。

harness 自己的测试用 pytest:

```bash
uv run --project agent-harness --extra test pytest agent-harness/tests -q
```

`test_backend.py` 与 `test_cli.py` 是注入假 transport 的单元测试;`test_live_cli.py` 会拉起一个真实服务实例做黑盒验证,所以需要本机能跑 `tsx`。

## 设计取舍

关键决策记录在 `docs/adr/`:

- **[ADR-0001](docs/adr/0001-ai-native-living-surface.md)** — 对话是唯一主操作面,借阅逻辑以"工具"形式暴露,AI 层可插拔。本地规则和真实模型共用同一套工具,所以业务逻辑在两种模式下完全一致。
- **[ADR-0002](docs/adr/0002-simple-scope-seed-data-sqlite.md)** — 种子书目 + 手动添加,单文件 SQLite 持久化,借阅状态机保持最小。
- **[ADR-0003](docs/adr/0003-multi-agent-circulation-librarian.md)** — 按权限把 AI 层拆成多个智能体,共享一个模型,只有提示词和上下文不同。已被 ADR-0004 取代。
- **[ADR-0004](docs/adr/0004-reference-agent-split.md)** — 检索从图书管理员里独立出来成为参考咨询智能体,形成当前的三智能体划分。
- **[ADR-0005](docs/adr/0005-llm-interaction-log.md)** — 交互日志保留模型原文而不是摘要,落 SQLite,用独立只读端点暴露,不改 `/api/chat` 契约。
- **[ADR-0006](docs/adr/0006-multica-bridge.md)** — Multica 桥:路由留在 Bridge,执行交给 Multica;写操作不过桥,因为超时意味着结果未知。含真机实测数据。
- **[ADR-0007](docs/adr/0007-catalog-overview-page.md)** — Catalog Overview 做成独立只读页面,而不是塞进书架侧边栏。
- **[ADR-0008](docs/adr/0008-server-backed-agent-cli.md)** — Agent CLI 通过 HTTP 调用服务端,使用 JSON、退出码、严格书名匹配与 request ID 回放保证自动化调用安全。

领域词汇表在 [CONTEXT.md](CONTEXT.md),是命名的唯一依据——比如统一用 Borrow 而不是 Checkout,用 Catalog 而不是 Inventory。改代码或写 issue 时以它为准。

## 注意

这是一个学习和演示用的项目,**没有做任何认证或访问控制**。任何能访问服务的人都能通过对话或直调 `POST /api/tools/*` 借书、还书、改书架,也能读到 `/admin.html` 与 `/api/llm-logs`(后者包含用户输入原文)。别直接暴露到公网。

`node:sqlite` 目前仍是 Node 的实验特性,启动时会有一行 `ExperimentalWarning`,是正常的。
