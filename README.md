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

首次启动会自动把种子书目(20 本)写入 `data/library.db`,之后重启数据保留。

其他脚本:

| 命令 | 作用 |
| --- | --- |
| `npm start` | 生产模式启动 |
| `npm test` | 跑单元测试(vitest) |
| `npm run typecheck` | TypeScript 类型检查 |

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
  catalog.ts      种子书目
public/           Web 前端、Catalog Overview、OpenAPI JSON 与 Swagger UI
agent-harness/    CLI-Anything Python harness、Agent SKILL 与黑盒测试
```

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

详细的 Agent 使用指引见 [`agent-harness/cli_anything/ai_library/SKILL.md`](agent-harness/cli_anything/ai_library/SKILL.md)。

## 设计取舍

关键决策记录在 `docs/adr/`，其中包括:

- **[ADR-0001](docs/adr/0001-ai-native-living-surface.md)** — 对话是唯一主操作面,借阅逻辑以"工具"形式暴露,AI 层可插拔。本地规则和真实模型共用同一套工具,所以业务逻辑在两种模式下完全一致。
- **[ADR-0002](docs/adr/0002-simple-scope-seed-data-sqlite.md)** — 种子书目 + 手动添加,单文件 SQLite 持久化,借阅状态机保持最小。
- **[ADR-0008](docs/adr/0008-server-backed-agent-cli.md)** — Agent CLI 通过 HTTP 调用服务端,使用 JSON、退出码、严格书名匹配与 request ID 回放保证自动化调用安全。

领域词汇表在 [CONTEXT.md](CONTEXT.md),是命名的唯一依据——比如统一用 Borrow 而不是 Checkout,用 Catalog 而不是 Inventory。改代码或写 issue 时以它为准。

## 注意

这是一个学习和演示用的项目,没有做用户认证——任何能访问服务的人都能借书、还书、改书架。别直接暴露到公网。

`node:sqlite` 目前仍是 Node 的实验特性,启动时会有一行 `ExperimentalWarning`,是正常的。
