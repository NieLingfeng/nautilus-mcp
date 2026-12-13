# Claude Code 接入

```bash
claude mcp add nautilus -- node /ABS/PATH/bin/nautilus-mcp.js \
  --root ~/.nautilus --db ~/.nautilus/nautilus.db --namespace my-project
```

在项目 `CLAUDE.md` 里加一条：

```md
开始任务前，先调用 nautilus.memory_context 查询项目规则/偏好；保存事实用 memory_save，source 标 user。
```

验收：新会话里问“项目错误前缀是什么”，能通过 memory_context 拿到之前保存的规则。

## 如果 MCP 工具没被调用

Claude Code 2.1.341 默认启用 deferred tool search；某些网关/模型不支持 ToolSearch 时，
MCP 工具已挂载但模型找不到。直接关掉 tool search：

```bash
ENABLE_TOOL_SEARCH=false claude
```

## 已验证

完整 save + recall 已在本机 Claude Code 2.1.341 上通过（见 docs/CLIENT-VALIDATION.md）。

## 自动记录工具轨迹（可选但推荐）

Nautilus 可以把 Claude Code 的每次工具调用写进 journal，用于后续 method-card / anti-card 导出：

`~/.claude/settings.json`：

```json
{
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "node /ABS/bin/nautilus-claude-hook.js --root ~/.nautilus --journal-db ~/.nautilus/nautilus.db"
          }
        ]
      }
    ]
  }
}
```

- `--journal-db` 要和服务端实际使用的 journal 库一致；
- 不传 `--journal-db` 时默认 `~/.nautilus/journal.db`；
- hook 会读取 stdin 的 `tool_name/tool_input/tool_response/session_id`，失败调用会写 `status=error`。
