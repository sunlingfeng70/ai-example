# 01 — 本地 Paperclip 实例 bootstrap 路径

**Type:** research
**Status:** resolved

## Question

在本机(已装 `paperclipai` v2026.428.0,无任何既有配置)把一个本地 Paperclip control plane 跑起来,需要哪些确切步骤?

具体要回答:

1. `paperclipai run` / `onboard` 的交互流程是什么样的?会问哪些问题(端口、company、DB)?有没有非交互方式?
2. 配置文件 `.paperclip/config.json` 的位置和内容结构(server 段端口、llm 段 provider/apiKey、database 段)?默认端口确实是 3100 吗?
3. 首次启动后怎么创建一个 company?命令行还是 API?company id 长什么样?
4. 怎么验证实例健康(`paperclipai doctor`?`GET /api/...`?)、怎么停掉、怎么重启、数据存在哪?
5. 在我们机器上实际跑通的最小验证方案:起实例 → 建 company → (可选)建第一个 agent,每一步给确切命令。

产出:一份可执行的逐步清单(命令 + 预期输出),让下一个会话照做就能在 5 分钟内起一个可用的本地实例。

## Answer

> 来源:`paperclipai` v2026.428.0 各子命令 `--help` 实测输出 + `dist/index.js` 源码。三个委派 subagent 均失败(01/02 超时、03 未写回),本答案由主会话直接调研写成。

### 1. 启动:有非交互方式

**`paperclipai onboard -y --run`** —— `-y/--yes` 接受 quickstart 默认值(未指定 `--bind` 时为「受信任的本地 loopback」)并立即启动;`--run` 表示存完配置就起服务。**不需要走交互向导。**

相关选项:
- `--bind <mode>` — 可达性预设:`loopback`(默认,仅本机)/ `lan` / `tailnet`
- `-c, --config <path>` — 配置文件路径
- `-d, --data-dir <path>` — 数据目录根(可隔离于 `~/.paperclip`)

另一条路是 **`paperclipai run`**(= onboard + doctor + 启动),它多两个参数:
- `-i, --instance <id>` — 本地实例 id(默认 `default`)
- `--repair` / `--no-repair` — doctor 阶段是否自动修复(**默认开启** `--repair`)

首次跑推荐 `paperclipai run`(带自检与自修复);要完全可控则 `paperclipai onboard -y` 后手动起。

### 2. 配置

`paperclipai configure -s <section>` 更新配置,**可配段为:`llm`、`database`、`logging`、`server`、`storage`、`secrets`**。

- `llm` 段结构极简:`{ provider: "claude"|"openai", apiKey?: string }` —— **注意它只用于 doctor 健康检查,不是 agent 干活的模型**(详见 [03](03-agent-creation.md))
- 默认服务端口 **3100**;内嵌 postgres 默认端口 **54329**
- 数据目录默认 `~/.paperclip`,可用 `-d/--data-dir` 隔离
- `paperclipai env` 打印部署所需环境变量(PORT / DATABASE_URL / PAPERCLIP_PUBLIC_URL / HEARTBEAT_SCHEDULER_INTERVAL_MS 等)

### 3. 首个身份与 company:走 bootstrap 邀请

**`paperclipai auth bootstrap-ceo`** —— 为「首个实例管理员」生成一次性 bootstrap 邀请 URL。这是身份/company 的入口。配套命令:

- `paperclipai auth login` — 让 CLI 取得 board-user 访问权
- `paperclipai auth whoami` — 查看当前 board-user 身份
- `paperclipai auth logout` — 移除凭据

之后 `paperclipai company list` 拿 companyId(几乎所有子命令都要 `-C, --company-id`)。

**注意:没有 `paperclipai company create` 子命令**——`company` 只有 `list` / `get` / `export` / `import` / `delete` 及 feedback 相关。company 应是 bootstrap-ceo 流程中产生的,这一点待实跑确认。

### 4. 健康检查与运维

- `paperclipai doctor`(别名 `--fix`)— 诊断;`--repair` 自动修复,`-y` 跳过确认提示
- `paperclipai dashboard` — 概览
- `paperclipai db:backup` — 一次性数据库备份
- `paperclipai worktree:make/list/cleanup` — 隔离实例(每个 git worktree 一个独立 Paperclip 实例),对本项目暂不需要

### 5. 最小验证清单

```bash
# 1) 起实例(首次:onboard + doctor + run,自动修复)
paperclipai run

# 2) 另开一个终端:确认服务在 3100
curl -s http://localhost:3100/api/health || curl -s http://localhost:3100/

# 3) 创建首个管理员身份(一次性邀请 URL,浏览器打开完成)
paperclipai auth bootstrap-ceo

# 4) CLI 登录并确认身份
paperclipai auth login
paperclipai auth whoami

# 5) 取 companyId
paperclipai company list

# 6) 自检
paperclipai doctor
```

### 遗留待实跑确认

- company 究竟在哪一步产生(bootstrap-ceo 流程内?还是需经 Web UI 建),因为没有 `company create` 命令
- `/api/health` 具体路径未验证(步骤 2 给了兜底)
- `paperclipai run` 首跑是否会因缺 llm apiKey 而在 doctor 阶段卡住(llm 段是可选的,但 doctor 会检查)