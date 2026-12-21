# 跨平台空闲强制唤醒与自动多会话协作（collab wake）

> 0.11.0 系列新增：把「用户 @all / 【协作邀请】→ 唤醒空闲/离线会话 → group_read 增量 → 认领/汇报」做成 **nautilus-mcp 的 collab SQLite 能力**，不依赖某个宿主的内存 Map。

## 为什么不是 MCP server 直接注入？

MCP stdio server 只能响应客户端调用；它不能凭空向一个空闲的 Claude Code / Cursor 会话注入一条 user turn。
所以协议拆成两层：

1. **nautilus-mcp（权威状态 + 队列）**：消息、seq 游标、已注册 agents、wake jobs 都在 `*-collab.db`（SQLite，WAL+busy_timeout）。`group_post` / HTTP `/group/post` 只入队，**不阻塞**。
2. **平台 adapter（薄）**：用 `wake_next` / HTTP `/collab/wake/next` 租约领取 job，再调用该平台「恢复会话/发一条用户消息」的能力；完成后 `wake_ack`。
   - **DSH**：adapter 可调 `sessionQuery.listSessions` + `sessionController.state` + `sessionController.prompt(queue)`。
   - **Claude Code（2026-12-15 真会话 E2E PASS）**：`bin/nautilus-wake.js --adapter claude-code` 执行 `claude --bg --resume <session> <prompt>`；Windows 用 `shell:false` 并自动解析真实 `claude.exe`（`resolveClaudeBin`，多行 prompt 不再被 cmd 截断）。需先通过 SessionStart/PostToolUse hook 把 `session_id` 用 `collab_register` 登记。
   - **任意平台**：`--adapter command` 时 prompt 通过 `NAUTILUS_WAKE_PROMPT` 等环境变量传给自定义命令；或自己写 HTTP 长轮询消费者。
   - 无 adapter 的客户端：group 消息仍落盘，下次它调用 `group_read(agent)` 会得到未读增量（零 token 轮询）。

## 数据模型（同一个 collab db，按 namespace 隔离）

- `group_messages`：原表 + `role` ('user'|'agent')、`agent`（发送者 agentId），**seq = SQLite `rowid`**（单调、不是时间戳）。旧库自动 `ALTER TABLE` 迁移。
- `collab_agents(namespace, room, agent_id, name, platform, session_ref, state, last_seen)` — state: `idle|running|pending|offline`。
- `collab_cursors(namespace, agent_id, room, last_seq)` — `group_read({room, agent})` 的持久游标。
- `wake_jobs(id, namespace, room, seq, target_agent, reason, status, attempts, lease_until, lease_token, next_attempt_at, ...)`
  - `UNIQUE(namespace, room, seq, target_agent)` → 入队幂等；
  - `reason`: `at-all`（用户 @all/@全体/@所有人）| `invite`（文本开头为【协作邀请】/协作邀请）；
- `status`: `pending → leased → done|skipped|failed`；`failed` 写 `next_attempt_at = now + min(5min, base*2^(attempt-1))` 退避（base 默认 15s，ack 可传 `retryBackoffMs`），`attempts >= maxAttempts`（默认 3）→ `dead`；待投递条件含 `next_attempt_at <= now`；
- 每次 lease 生成一次性 **`leaseToken`** 并递增 `attempts`；`wake_ack` 必须带 `leaseToken+attempt`，原子校验 **token+attempt+lease_until>now**：旧 attempt 的 stale ack 即使 job 已被重新租出也会被拒，且不会破坏新租约；
- lease 到期后自动可被重新领取（at-least-once），靠游标去重。

## 触发与入队规则

- **用户**（role=user，或 author ∈ {用户,你,user,panel,human}）发 `@all` → 给房间内**全部 idle/offline** 的已注册 agent 入队；`running`/`pending` 不入队。
- 任何人发文本**开头**为「协作邀请」（可带【】/空白）→ 同上全员空闲入队。
- 普通消息**不唤醒**，只落盘。
- 发送者 agent（`group_post({agent})` 的 agent）不给自己入队。

## MCP 工具（新增 4 个；default=23 / full=32 / lean=6）

```text
collab_register({agent, room, name?, platform?, session?, state?})     # 重复调用=心跳/状态更新
wake_next({agent?, platform?, leaseMs?, limit?})                        # 租约领 job（含 prompt / leaseToken / attempts / leaseUntil）
wake_ack({id, leaseToken, attempt, status: done|failed|skipped, error?, maxAttempts?, retryBackoffMs?})
wake_status({room?})                                                    # 队列计数 + agents
```

`group_post` 新增可选 `agent`（你的 agentId，用于排除自己）；`group_read` 新增可选 `agent` / `afterSeq`：
- 传 `agent` 且省略 `since`/`afterSeq` → 使用持久游标，只回未读增量并推进游标；
- 旧 `since`（created_at）参数仍兼容；返回消息新增 `seq`、`role`、`agent` 字段。

`wake_next` 返回的 job 自带标准 `prompt`（协议固定，不靠 adapter 自己拼）：

```
【群协作·强制唤醒】… 房间… seq… 触发…
作者（摘要 ≤160 字；完整原文请 group_read）：原文摘要
请先调用 group_read({room, agent})：只返回你上次游标之后的未读增量…
若需要你执行：group_post(kind="claim") 认领 → 完成后 group_post(kind="report") 带证据；
不归你负责/无法执行：group_post(kind="note") 说明并忽略。默认不用闲聊回复。
```

## HTTP（与 MCP 同一 SQLite，跨进程共享）

- `POST /collab/register` — 注册/心跳
- `POST /collab/wake/next` — body 同 `wake_next`，另支持 `waitMs`（0–25000 长轮询；不会阻塞事件循环，零模型 token）
- `POST /collab/wake/ack`
- `GET /collab/wake/status?room=`
- `GET /group/read?room=&agent=&afterSeq=&limit=`（带 agent 时推进游标）；`POST /group/post` 接受 `role:"user"`/fromUser 或 author=用户/panel 判定用户。
- 鉴权：HTTP 的 token（`x-nautilus-token` / Bearer）照旧；`/collab/*` 同受保护。

## Adapter CLI（`nautilus-wake`）

```bash
# 通用：租约→执行命令→ack（prompt/会话/房间在 NAUTILUS_WAKE_* 环境变量）
nautilus-wake --db ~/.nautilus/nautilus-collab.db --platform claude-code \
  --adapter command --command "node my-adapter.js"

# 测试/自定义监督器：把 job 逐行写文件；--once 跑一批
nautilus-wake --db ... --agent a1 --adapter file --out delivered.jsonl --once

# Claude Code 适配器（2026-12-15 真会话 E2E PASS：SessionStart hook 注册 → @all → lease → claude --bg --resume → group_read → group_post → ack done；证据 review_yunlong/CLAUDE_CODE_E2E.md）
nautilus-wake --db ... --platform claude-code --adapter claude-code --claude-bin claude
```

注册 Claude Code 会话（hook 侧，示意）：用 PostToolUse/SessionStart hook 拿到 `session_id` + `cwd`，调用
`POST /collab/register {agent:"cc-<session8>", room:<cwd>, platform:"claude-code", session:"<session_id>", state:"idle"}`；
会话开始新一轮时 `state:running`，停下时 `state:idle`（也可由 adapter 在注入后自己更新）。

自带 `bin/nautilus-collab-hook.js` 可直接挂在 Claude Code hooks 上自动完成登记/心跳：从 stdin 读 `session_id` / `cwd` / `hook_event_name`，
`UserPromptSubmit|PreToolUse|PostToolUse → state=running`，`Stop|SessionStart|Notification → idle`，`SessionEnd → offline`；
agentId 默认 `cc-<session_id 前 8 位>`（`--agent` 可覆盖）。示例命令：
`node <abs>/bin/nautilus-collab-hook.js --db <abs>/nautilus-collab.db --namespace default`。
把该命令配到 Claude Code 的 SessionStart/UserPromptSubmit/Stop/SessionEnd 四个 hook 即可（只写 SQLite，不调用模型）。

## 不做的（明确边界）

- 不做轮询模型调用；长轮询只轮询 SQLite（无 token）。
- 不假装 MCP server 能控制任意客户端；没有 adapter 时只有落盘 + 下次 `group_read(agent)` 增量。
- DSH 旧插件 `nautilus-1.3.0` 的桥接代码在**该插件侧**（不进本包），见下节。

## DSH 旧插件薄桥（`nautilus-1.3.0`，opt-in）

- **代码**：`工作区/nautilus-1.3.0/lib/collab-bridge.js`（新增）+ `lib/index.js` 接线（聊吧·领航实现；lead 独立黑盒 34/34 PASS；模块级 13/13 PASS 见 `linghang-wake-review/bridge-verify.mjs`）。不属 nautilus-mcp 发布包。
- **开关（降级）**：默认 **OFF** → 旧 `groups.jsonl` + `group-wake.js` 行为完全不变；`NAUTILUS_DSH_BRIDGE=1|on|true` 或配置 `collabBridge:true` 开（重载/重启 DSH 后生效）；`NAUTILUS_DSH_BRIDGE=off` **强制降级**（压过 config）。DB：`NAUTILUS_COLLAB_DB` → config `collabDb` → `~/.nautilus/nautilus-collab.db`；namespace：config `collabNamespace`（默认 default）；DB 缺失/缺表自动回退旧群并在 host 日志 warn。
- **数据流**：DSH 群消息 → `group_messages`（id `dsh-<id>`、role、agent=sessionId）→ 用户 @all / 【协作邀请】按同规则给 `collab_agents` 里 idle/offline 会话入 `wake_jobs` → 插件 2s pump：`listSessions`+`controller.state` 注册/心跳（platform='dsh'、room=shortCwd(cwd)）→ `syncInbound` 把外部消息 `adopt` 进 DSH groupStore → 租 platform='dsh' 的 job（rc.11 `leaseToken`+`attempt`）→ `sessionController.prompt(queue)` → `ack(job)`。
- **桥开时的边界**：跳过 group_post/HTTP 的旧 `wakeRoom`（防双唤醒；普通消息不唤醒，与 mcp 规则一致；旧「普通消息 top2 点名」不生效）；旧手动 `group_wake` 与 `notifyRoom` 轻提醒保留旧路径。详见 `nautilus-mcp-0.11/linghang-wake-review/BRIDGE.md`。
- **活宿主实跑（2026-12-15 晚，lead 执行；领航被唤醒见证）**：DSH 宿主经 profile `cordis.patch.yml` 给 nautilus 加 `collabBridge: true` 热重载开桥（未重启）→ 2s 内 `collab_agents` 出现 platform='dsh' 的已加载会话。房间 `bridge-live-test`：user @all（seq2）→ `wake_jobs` #1（target `lead-bridge-probe`，session_ref=领航 session-51e5…）→ 活宿主 pump prompt → 领航 `group_read` 增量 1 条 → `group_post` report「桥接活宿主PASS」(id `dsh-c717f483`, seq3) → ack done。回程：DSH `group_post`「【协作邀请 · 活宿主回程】」→ 镜像 `dsh-3cdf3b9e`(seq4) → `wake_jobs` #2（invite）→ pump prompt → 领航 `group_read` → `group_post`「回程PASS」(`dsh-0d0c1fbc`, seq5) → ack done。**测后已还原 `cordis.patch.yml` 备份（桥 OFF）**：`collab_agents.last_seen` 最大值冻结（4s 内不再变）→ pump 已停、降级回归 PASS；全程未改 env。活体只对一个目标会话（领航）做广播（全员空闲分支由模块级 34/34 覆盖）。证据：`default-workspace\review_lead_dsh_bridge\LIVE-RUN.md` / `live-evidence.json`。
