# 02 — 同步 heartbeat 触发机制

**Type:** research
**Status:** resolved

## Question

ai-library 的聊天是同步的(发消息 → 立即要回复)。Paperclip 原生是异步 heartbeat。要把两者桥接,需要弄清「同步触发一个 agent 并等到它完成」的确切机制:

1. `paperclipai heartbeat run` 子命令:确切参数(`--agent-id`?`--timeout-ms`?`--trigger`?`--json`?)、它是如何工作的(是 POST wakeup 然后轮询 events 吗?)、什么时候返回、返回什么、超时语义。
2. API 层的同步路径:`POST /api/agents/:agentId/heartbeat/invoke` 的请求/响应契约;`GET /api/heartbeat-runs/{runId}/events` 的轮询格式(afterSeq、terminal 状态);默认有没有「invoke 后阻塞直到完成」的端点,还是必须自己轮询。
3. 从 Node 代码里调用这套 API 的最小示例(用 `PAPERCLIP_API_KEY` Bearer 认证 + `X-Paperclip-Run-Id` 头),包括超时/失败时怎么判断降级。
4. `heartbeat run` 与 `heartbeat/invoke` 的区别:哪个更适合在 ai-library 服务端代码里调用?

产出:准确的 API/CLI 调用示例(请求/响应字段、轮询循环伪代码),供原型单子直接复用。

## Answer

> 来源:`paperclipai heartbeat run --help` 实测 + CLI `dist/index.js` 中 `heartbeatRun` 实现(≈13402 行)。委派的 subagent 超时,本答案由主会话直接调研写成。

### 1. `paperclipai heartbeat run` —— 本质上就是同步的

命令说明即「**Run one agent heartbeat and stream live logs**」。参数:

| 参数 | 说明 |
| --- | --- |
| `-a, --agent-id <agentId>` | 要唤醒的 agent |
| `--source <source>` | 调用来源:`timer` \| `assignment` \| `on_demand` \| `automation`(默认 `on_demand`) |
| `--trigger <trigger>` | 触发细节:`manual` \| `ping` \| `callback` \| `system`(默认 `manual`) |
| `--timeout-ms <ms>` | **放弃前最长等待时间**(默认 `"0"` = 不超时) |
| `--api-base <url>` / `--api-key <token>` | 目标实例与 Bearer 令牌 |
| `--json` | 输出原始 JSON |
| `--debug` | 显示 adapter 原始 stdout/stderr JSON 分块 |

**内部机制**(读 `heartbeatRun` 实现):

1. `POST /api/agents/{agentId}/wakeup` 拿到 `runId`
2. 循环轮询 `GET /api/heartbeat-runs/{runId}/events?afterSeq={lastSeq}` 流式取事件并打印
3. 同时查 `GET /api/companies/{companyId}/heartbeat-runs?agentId=...` 判断是否已达终态
4. 到终态或 `--timeout-ms` 耗尽才返回

也就是说:**「唤醒 + 等到跑完」这条同步路径官方已经实现好了**,`--timeout-ms` 正是我们桥接时需要的超时闸门。

### 2. API 层

- 唤醒:`POST /api/agents/{agentId}/wakeup`(CLI 走的就是这个)
- 另有 `POST /api/agents/:agentId/heartbeat/invoke` 手动触发(paperclip 技能文档提及)
- 事件轮询:`GET /api/heartbeat-runs/{runId}/events?afterSeq={n}` —— `afterSeq` 做增量游标
- 运行列表/状态:`GET /api/companies/{companyId}/heartbeat-runs?agentId={id}`

**没有「invoke 后阻塞直到完成」的单一端点**——必须自己轮询(CLI 就是这么做的)。

### 3. 从 Node 同步等一次 heartbeat(桥接伪代码)

```ts
const H = { Authorization: `Bearer ${process.env.PAPERCLIP_API_KEY}` };

async function runHeartbeatSync(agentId: string, timeoutMs = 60_000) {
  const wake = await fetch(`${API}/api/agents/${agentId}/wakeup`, {
    method: "POST",
    headers: { ...H, "Content-Type": "application/json" },
    body: JSON.stringify({ source: "on_demand", trigger: "manual" }),
  });
  if (!wake.ok) return null;                    // → 降级到本地规则
  const { runId } = await wake.json();

  const deadline = Date.now() + timeoutMs;
  let afterSeq = 0;
  while (Date.now() < deadline) {
    const ev = await fetch(
      `${API}/api/heartbeat-runs/${runId}/events?afterSeq=${afterSeq}`, { headers: H }
    );
    const { events = [] } = await ev.json();
    for (const e of events) afterSeq = Math.max(afterSeq, e.seq);
    if (events.some(isTerminal)) return collectOutput(events);
    await sleep(500);
  }
  return null;                                  // → 超时,降级
}
```

修改类请求要带 `X-Paperclip-Run-Id: $PAPERCLIP_RUN_ID`(见 paperclip 技能);此处是外部主动唤醒,无 run 上下文,故只需 Bearer。

### 4. `heartbeat run`(CLI)vs `wakeup` + 轮询(API):推荐后者

服务端代码里应**直接调 API**,不要 spawn CLI:

- 不必为每条聊天消息付一次 Node 进程启动开销
- 超时/取消可直接用 `AbortController`,而不是杀子进程
- 拿到的是结构化 JSON,不需要解析 CLI 输出

`heartbeat run` 的价值在**手工调试**——`--debug` 能看 adapter 原始 stdout/stderr,原型阶段排查 agent 为什么不干活时非常有用。

### 遗留待实跑确认

- `/wakeup` 响应体里 `runId` 的确切字段名,以及 events 的 `seq` / 终态标记(`status`?`type`?)的确切形状 —— 需起实例后实测一次
- 一次 opencode heartbeat 的真实耗时(决定 `timeoutMs` 取值与聊天可接受的等待上限)