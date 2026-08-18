# ADR-0008: Server-backed Agent CLI

**日期**: 2026-08-18  
**状态**: 已接受  
**决策者**: 项目维护者

## 背景

AI 图书馆已有两种服务端客户:Web 聊天界面与 Tool Surface(`POST /api/tools/:tool`)。外部智能体还需要一个稳定的本地命令行入口,以便在不模仿浏览器交互的情况下查询和操作 Catalog。

HKUDS/CLI-Anything 的交付形态是独立 Python harness:命令分组、机器可读输出、测试与 `SKILL.md`。它可以包装 HTTP 服务,不要求把目标系统嵌入 Python。因此本项目需要决定 CLI 是直接读 SQLite、管理 Node 服务,还是作为现有服务端契约的客户。

## 决定

- 创建仓库内 `agent-harness/` Python 包,正式命令为 `cli-anything-ai-library`;首版以 `python -m pip install -e ./agent-harness` 安装,不发布 PyPI 或 CLI-Hub。
- CLI 是 HTTP 客户:它只连接已经运行的 Express 服务,不直接读取 SQLite,不启动或管理 Node 进程。服务地址优先级固定为 `--base-url` > `AI_LIBRARY_URL` > `http://127.0.0.1:3100`。
- 首版提供五个顶级命令:`search`、`borrow`、`return`、`add` 与 `chat`。直接 Tool 命令是确定性操作的首选;`chat` 保持 Web 聊天相同的完整自然语言能力。
- 默认输出为稳定 JSON 信封。成功为 `{ "ok": true, "data": ..., "requestId": ... }`;失败为 `{ "ok": false, "error": { "code": ..., "message": ... }, "requestId": ... }`。`--human` 只打印服务端 message。业务失败退出码为 2;连接、超时或协议错误退出码为 3。
- CLI 写命令与 `chat` 接收可选 `--request-id`;未提供时生成 UUID v4。相同 request ID 与相同规范化请求必须回放首次完整终态结果,并标记 `replayed: true`;同一 ID 对应不同请求时返回 `REQUEST_ID_CONFLICT`。只有已完成的业务结果会被缓存;网络、超时和协议异常不缓存。CLI 不自动重试,调用方使用同一 request ID 显式重放。
- `borrow` 与 `return` 的 CLI 请求一律传 `exactTitle: true`,使服务端拒绝部分书名匹配。现有非 CLI 客户不传该字段时保持兼容的部分匹配。
- 服务端支持 `AI_LIBRARY_DB_PATH`,让黑盒测试可以在临时 SQLite 文件中启动隔离实例,而生产默认仍使用 `data/library.db`。

## 后果

### 正面

- Web、Multica 与 CLI 共用 HTTP 服务端和业务规则,避免 Python 与 TypeScript 各维护一套 Catalog 行为。
- Agent 有确定的 JSON、退出码、错误码和请求重放契约,可安全地将超时与业务失败区分开。
- 严格书名匹配降低直接命令误借或误还相近 Book 的风险。
- 黑盒测试可验证 Python harness 与 Express 契约,同时不污染开发 Catalog。

### 负面

- CLI 调用前必须有可达的服务;首版不提供自动启动体验。
- Chat 幂等需要服务端缓存完整回复,包含本地 LLM 或 Multica 路径的终态结果。
- 新增 Python 3.10+、Click 与 requests 作为 harness 的开发运行时依赖。

## 替代方案

### 方案 A:Python 直接访问 SQLite

**拒绝理由**:会绕过 Tool Surface、聊天编排、LLM 交互日志和未来服务端鉴权;Python 与 TypeScript 也会复制业务逻辑。

### 方案 B:Node 原生命令行工具

**拒绝理由**:能复用模块,但不符合 CLI-Anything 的 Python harness 交付和 `SKILL.md` 约定。

### 方案 C:CLI 自动启动 Express

**拒绝理由**:Python harness 会承担 npm、端口冲突、子进程清理与服务生命周期的职责,超出 Agent CLI 的范围。

## 相关决策

- ADR-0001:对话与 Tool 是同一业务逻辑的不同客户。
- ADR-0002:Book 状态只允许 `available ⇄ borrowed`。
- ADR-0006:远端执行的写操作需要真实工具结果,不能只信 Agent 话术。
- CONTEXT.md:Tool Surface 是外部智能体操作借阅逻辑的唯一网络入口。
