# Roadmap — Nautilus cross-framework (route C)

目标：把 Nautilus 的记忆/治理能力做成跨框架、模型无关的层，而不是重写 DSH 插件。

## Phase 0 — 核心 + MCP（已完成）

- [x] `MemoryStore`：JSONL、tier（verified/corroborated/candidate）、去重、脱敏、搜索；
- [x] MCP stdio server：initialize / tools/list / tools/call / ping；
- [x] 工具：memory_save/recall/search/verify/forget/stats/export；
- [x] 从 DSH 插件 `memories.jsonl` 迁移；
- [x] `nautilus-config` 生成客户端配置；
- [x] 测试 11/11（core 7 + MCP 2 + import 2）。

## Phase 1 — 服务化（已完成）

- [x] SQLite/WAL 存储（多进程安全）；
- [x] namespace：user/project/agent 作用域 + 鉴权；
- [x] HTTP/JSON API（`POST /memory/save`、`/memory/recall`…）；
- [x] 导入/导出 JSONL、备份；
- [x] 并发与迁移测试（HTTP 多 namespace、SQLite 持久化）。

验收：API 与 MCP 共用同一存储；namespace 隔离通过测试。

## Phase 2 — 框架适配

- [x] 通用 `memory_context` 上下文块 + `nautilus-context` CLI；
- [x] Claude Code / Cursor / LangGraph / OpenAI Agents 示例；
- [ ] Claude Code（MCP + hooks/rules 自动注入）；
- [ ] Cursor（MCP + rules 文件）；
- [ ] LangGraph（callback 自动 recall/inject）；
- [ ] OpenAI Agents SDK（tool + context）；
- [ ] 通用 `nautilus-context` 工具：返回可直接拼进 system prompt 的记忆块。

验收：至少 3 个框架端到端 demo；自动注入有降级说明。

## Phase 3 — 协作与治理

- [x] 群聊/多 agent 消息（SQLite）；
- [x] 跨平台空闲强制唤醒：message seq + agent registry + 持久游标 + wake_jobs（唯一键/租约/attempts/退避）+ `wake_next/ack/status` + HTTP 长轮询 + `nautilus-wake` adapter CLI（`@all`/【协作邀请】触发；MCP 不能直推 → 平台 adapter 契约）；
- [x] 任务方案投票（覆盖票、namespace 隔离）；
- [x] 受保护协议（approval + 审计，正文仅审批后可读）；
- [x] 协议正文 AES-256-GCM 加密（`NAUTILUS_PROTOCOL_SECRET`）；
- [x] 主密码轮换/明文一键加密（`nautilus-rekey`）；
- [ ] 技能卡/反例卡蒸馏；
- [x] governor：时间/工具预算（MCP + HTTP）；
- [x] `policy_check`：完成即停/委派闸门（框架侧调用即可）。

## Phase 4 — 面板与训练

- [x] 最小 Web 面板（记忆/协议审批/群聊/governor）；
- [ ] 记忆验证队列/日志详情；
- [x] 多 namespace 下拉与记忆编辑；
- [x] 记忆搜索/删除/训练集导出按钮；
- [x] `memory_export` 生产级训练集（facts/sft + journal 的 trajectories/agent-sft）；
- [ ] 评测门控（Arena 风格）。

## Phase 5 — 发布

- [ ] npm 包 + GitHub Release；
- [ ] 兼容性矩阵（Node 版本、客户端版本）；
- [ ] 迁移指南、隐私说明、威胁模型。

## 工程量（1 人，AI 辅助）

| Phase | 估计 |
| --- | --- |
| 0 | 已完成（本次） |
| 1 | 2–3 周 |
| 2 | 3–5 周 |
| 3 | 4–6 周 |
| 4 | 4–8 周 |
| 5 | 1–2 周 |

关键风险：并发存储、各框架钩子差异、自动注入的上下文预算。
