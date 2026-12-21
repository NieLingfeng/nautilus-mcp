> 历史归档：本文件记录 0.6–0.10 阶段的验证；工具数量/模型名/测试数以当前 README、CHANGELOG（0.11.0-rc.2）为准。

# v0.5.0 发布说明

## 这是什么

Nautilus 从 DSH 插件抽出的跨框架记忆/治理层：核心库 + MCP server + HTTP API + Web 面板。
模型无关：任何 DSH/MCP 客户端都能用，记忆与 UI 不绑定 DeepSeek。

## 兼容矩阵（已验证 / 待验证）

| 客户端 | 接入方式 | 状态 |
| --- | --- | --- |
| 通用 MCP 客户端 | stdio | ✅ 本项目 e2e 测试 |
| 官方 MCP SDK 1.32.2 | stdio | ✅ 实测（tools + resources list/read） |
| Claude Code 2.1.341 | `claude mcp add` | ✅ 完整 e2e（注册/health/27 工具/save+recall，`ENABLE_TOOL_SEARCH=false`） |
| Cursor / Cline / Continue | mcp.json + rules | ⚠️ 配置已给，待真实客户端验证 |
| Claude Desktop | mcpServers JSON | ⚠️ 待验证 |
| LangGraph | HTTP `/context` + `/memory/save` | ✅ 示例代码 |
| OpenAI Agents SDK | HTTP 工具封装 | ✅ 示例代码 |
| DSH 插件 | 原插件 | ✅ 已有 |

## 安装

```bash
npm install -g nautilus-mcp     # 或 npm install ./nautilus-mcp-0.5.0.tgz
nautilus-mcp --root ~/.nautilus --db ~/.nautilus/nautilus.db
nautilus-http --db ~/.nautilus/nautilus.db --port 8787 --token secret
```

## 迁移

```bash
nautilus-import \
  --from ~/.dsh/nautilus/memories.jsonl \
  --journal ~/.dsh/nautilus/task-journal.jsonl \
  --to ~/.nautilus
```

## 已知限制

- 自动注入依赖客户端调用 `memory_context` / rules 刷新；
- 完成即停/委派闸门是 `policy_check` 建议，不是自动拦截；
- 协议审批无 UI 通知（面板轮询）；
- 未做多用户权限与速率限制。
