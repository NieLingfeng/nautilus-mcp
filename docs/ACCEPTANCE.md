# 验收标准（v0.10.1 收尾 + v0.11.0-rc.1 增量）

> 先写标准，再写/补测试。每项独立 commit。

## A. 卡片 provenance

- journal 生成的 method/anti card 必须带：
  - `cardAuthor: "template"`
  - `cardGenerator: "nautilus-journal/v1"`
- `nautilus-distill` 默认拒绝 `cardAuthor` 为 `claude` / `anthropic` / `unknown` 的卡片；
- manifest 必须出现 `rejected.cardProvenance` 计数；
- 测试：`test/journal.test.js`、`test/distill.test.js`。

## B. 协议加密 v2

- 新密文以 `v2:` 开头；
- AAD 为 `nautilus:v2:<namespace>:<protocolId>`；
- 同 namespace 跨条目拼接密文必须解密失败；
- 跨 namespace 拼接密文必须解密失败；
- 旧 v1 密文（无 `v2:` 前缀）必须仍可只读解密；
- `nautilus-rekey` 后所有协议都为 v2；
- 测试：`test/protocol.test.js`、`test/rekey.test.js`。

## C. 治理硬模式

- `--enforce-governor` 时：
  - MCP 工具超预算返回 `isError`，文本含 `governor budget exceeded`；
  - HTTP 端点超预算返回 **429**；
- 只覆盖经过 Nautilus 的调用；客户端直连外部工具不在强制范围；
- 测试：`test/mcp.test.js`、`test/http.test.js`。

## D. 工具分档

- `lean` = 6 个工具；
- `default` = 23 个工具（含 job_status/job_list 与 4 个 collab wake 工具）；
- `full` = 32 个工具；
- 调用未暴露工具返回 `-32602`；
- 测试：`test/mcp.test.js`。

## E. 发布检查

- `npm test` 全绿；
- 安装包 `tools/list` full=32、default=23、lean=6；
- 七件套导出存在；
- HTTP 硬治理首次 200、第二次 429；
- 文档：holdout 0/10 前置、DPO 标 smoke test。

## F. 异步导出任务（v0.11.0-rc.1）

- `memory_export({async:true})` / `journal_export({async:true})` 返回 `jobId`（queued/running/done/failed/cancelled）；
- `job_status` / `job_list` 可查询；完成后 result.dir 含七件套，重复导出目录不覆盖；
- HTTP：`POST /memory/export?async=1` 返回 202 + jobId；`GET /jobs/:id` 轮询至 done；`GET /jobs` 可列；
- 导出在 worker_threads 执行（不阻塞事件循环）；
- 测试：`test/mcp.test.js`（异步导出）、`test/http.test.js`（异步导出）。

## G. SQLite 并发写（v0.11.0-rc.1）

- WAL + `busy_timeout=5000`；4 进程 × 25 条并发写全部落库（100 条）；
- 测试：`test/sqlite.test.js`。

## H. 合法蒸馏门控（v0.11.0-rc.1）

- distill 输出 `holdout.jsonl` + `holdout.sha256` + `holdout.meta.json`，manifest 记录 hash；train/holdout 不重叠；
- `train_qlora.py` / `train_dpo.py` 拒绝 holdout/eval 输入并只读 train；`eval_qa.py` 先校验 holdout.sha256；
- 9B QLoRA/DPO 手册与 smoke report.json 规范：`distill/QLORA-9B.md`；
- 测试：`test/distill.test.js`（holdout 冻结与哈希）。

## I. 跨平台空闲强制唤醒（collab wake）

- `group_messages.seq` 来自 `rowid`（单调，同一毫秒不撞）；旧库自动迁移 `role`/`agent` 列；
- `collab_agents` / `collab_cursors` / `wake_jobs` 全部落 collab SQLite；`wake_jobs` 按 `(namespace,room,seq,target_agent)` 唯一幂等；
- 用户 `@all` 或文本以「协作邀请」开头 → 仅给房间内 state=idle|offline 的已注册 agent 入队；running/pending、发送者、其它房间不入队；普通消息不唤醒；
- `wake_next` lease（attempts/leaseUntil/过期重投）、`wake_ack`（done/failed/skipped，failed 至 maxAttempts→dead）；
- `group_read({agent})` 按持久 seq 游标只返回未读增量；旧 `since` 兼容；
- HTTP `/collab/register`、`/collab/wake/next`（长轮询）、`/collab/wake/ack`、`/collab/wake/status`；MCP 同 4 个工具；`bin/nautilus-wake.js` 可插拔 adapter（file/command/claude-code/print）；文档 `docs/COLLAB-WAKE.md`；
- 测试：`test/collab-wake.test.js`（13 条：seq、@all、邀请、游标、lease/重投/dead、HTTP、CLI file adapter、MCP e2e、HTTP↔MCP 共库、leaseToken/attempt stale-ack、failed next_attempt_at 退避）；`wake_ack` 必须带 `leaseToken+attempt`。

## 当前测试数

- **93/93**（0.11.0 含 collab wake 13 条；此前 80/80）。
