# 客户端兼容指南

## 总览

| 客户端 | 配置方式 | 自动注入 | 状态 |
| --- | --- | --- | --- |
| Claude Code 2.1.341 | `claude mcp add` | `memory_context` 工具 / MCP instructions | ✅ 完整 e2e（save+recall） |
| 官方 MCP SDK 1.32.2 | `Client + StdioClientTransport` | 调用工具 | ✅ tools + resources |
| Cursor | `~/.cursor/mcp.json` | MCP 工具 + rules 文件 | ⚠️ 配置就绪，未跑真实客户端 |
| Cline / Continue | 各自 MCP 配置 | MCP 工具 | ⚠️ 配置就绪，未跑真实客户端 |
| Claude Desktop | `claude_desktop_config.json` | MCP 工具 | ⚠️ 配置就绪，未跑真实客户端 |
| LangGraph | HTTP `/context` | 自己拼 system prompt | ✅ 示例代码 |
| OpenAI Agents SDK | HTTP 工具封装 | 调用工具 | ✅ 示例代码 |

## Claude Code

```bash
claude mcp add -s user nautilus -- \
  node /ABS/bin/nautilus-mcp.js --root ~/.nautilus --db ~/.nautilus/nautilus.db
ENABLE_TOOL_SEARCH=false claude
```

- `ENABLE_TOOL_SEARCH=false` 解决某些网关/模型不支持 deferred ToolSearch 的问题；
- 验证：`claude mcp list` 显示 `✔ Connected`；会话里问“项目错误前缀是什么”。

## Cursor

`~/.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "nautilus": {
      "command": "node",
      "args": ["/ABS/bin/nautilus-mcp.js", "--root", "/home/you/.nautilus", "--db", "/home/you/.nautilus/nautilus.db"]
    }
  }
}
```

静态规则（可选，记忆更新后重跑）：

```bash
node /ABS/bin/nautilus-context.js --root ~/.nautilus --query "项目规则" \
  --out .cursor/rules/nautilus.mdc
```

## Cline / Continue

在扩展的 MCP Servers 设置里添加同样的 `command/args`（stdio）。
Cline：Settings → MCP Servers → Edit JSON；Continue：`config.json` 的 `mcpServers`。

## Claude Desktop

`claude_desktop_config.json`：

```json
{
  "mcpServers": {
    "nautilus": {
      "command": "node",
      "args": ["/ABS/bin/nautilus-mcp.js", "--root", "/home/you/.nautilus"]
    }
  }
}
```

重启客户端，在工具列表里应看到 `memory_*` / `group_*` / `protocol_*`。

## 验证清单

1. 客户端里能看到 Nautilus 的 26+ 工具；
2. 调 `memory_save` 保存一条 `source=user`；
3. 新会话调 `memory_recall`，能召回；
4. 调 `memory_context`，返回带 header 的记忆块；
5. 不设置 `NAUTILUS_PROTOCOL_SECRET` 时协议为明文；设置后 `encrypted: true`。
