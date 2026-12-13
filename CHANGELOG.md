# Changelog

## 0.8.1

- 安装包端到端复现：7-file export + distill --preference + replay

## 0.7.0

- Experience Distillation pipeline: `nautilus-distill`, QLoRA train/eval scripts
- method/anti cards + path replay (`nautilus-replay`)
- Claude Code PostToolUse journal hook (`nautilus-claude-hook`)
- unified 7-file export with `report.json`, safety/provenance filtering
- 58/58 tests; 135M CPU smoke experiments (fact 0→50%, behavior holdout 12/12)

## 0.5.0

- 决策日志 `journal_log/list/export` + `trajectories.jsonl` / `agent-sft.jsonl`
- `policy_check`：测试通过/预算超限即停；<12 模块有规则时禁止委派
- 协议正文 AES-256-GCM 加密 + `nautilus-rekey` 主密码轮换
- 协议审批与审计（request/decide/read）
- Web 面板：记忆搜索/编辑/删除、协议审批、群聊、governor、训练导出
- MCP 工具 27 个；HTTP API 20+；SQLite/WAL + namespace 隔离
- 从 DSH 插件迁移记忆与决策日志
- MCP 端到端示例、框架示例（Claude Code/Cursor/LangGraph/OpenAI Agents）
- 测试 51/51

## 0.4.0

- `policy_check`（完成即停/委派闸门）

## 0.3.1

- `nautilus-rekey` 主密码轮换/明文一键加密

## 0.3.0

- 协议正文 AES-256-GCM 加密

## 0.2.0

- SQLite/WAL、namespace、HTTP API、Web 面板、v0.2.0 发布包

## 0.1.0

- 核心 MemoryStore + MCP stdio server + 导入/配置 CLI
