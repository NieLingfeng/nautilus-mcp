# Nautilus MCP v0.6.0

跨框架、模型无关的记忆/治理层。Nautilus 从 DSH 插件抽出核心能力，做成 MCP server + HTTP API + Web 面板。

## 亮点

- **任何 MCP 客户端可用**：Claude Code 2.1.341 完整 e2e（save+recall），官方 MCP SDK 1.32.2 tools/resources 通过；
- **记忆分级**：verified / corroborated / candidate，默认只注入 verified；
- **SQLite/WAL + namespace**：多会话并发、项目隔离；
- **协作**：群聊、方案投票、受保护协议（approval + 审计）；
- **安全**：协议正文 AES-256-GCM 加密 + `nautilus-rekey` 主密码轮换；
- **治理**：`governor_tick` 预算、`policy_check` 完成即停/委派闸门；
- **训练导出**：facts / sft / trajectories / agent-sft；
- **Web 面板**：记忆搜索/编辑/删除、协议审批、群聊、导出；
- **迁移**：从 DSH 插件导入 memories + task-journal。

## 安装

```bash
npm install -g nautilus-mcp
nautilus-mcp --root ~/.nautilus --db ~/.nautilus/nautilus.db
nautilus-http --db ~/.nautilus/nautilus.db --port 8787 --token secret
```

Claude Code:

```bash
claude mcp add -s user nautilus -- nautilus-mcp --root ~/.nautilus --db ~/.nautilus/nautilus.db
ENABLE_TOOL_SEARCH=false claude
```

## 迁移

```bash
nautilus-import \
  --from ~/.dsh/nautilus/memories.jsonl \
  --journal ~/.dsh/nautilus/task-journal.jsonl \
  --to ~/.nautilus
```

## 已知限制

- Cursor/Cline/Claude Desktop 尚未在真实客户端验证（配置已给）；
- 自动注入依赖 `memory_context` 工具或静态 rules；
- `policy_check` 只是建议，不自动拦截；
- 协议主密码丢失不可恢复。

## 测试

- 52/52 单元/集成测试；
- 官方 MCP SDK：tools + resources；
- Claude Code 2.1.341：完整 save + recall，数据落库 verified。

MIT
