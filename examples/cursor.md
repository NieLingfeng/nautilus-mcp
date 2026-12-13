# Cursor 接入

1. `~/.cursor/mcp.json` 加 MCP server（同 Claude Code 的 JSON 配置）。
2. 生成静态规则文件（Cursor 不会自动注入，需要刷新）：

```bash
node /ABS/PATH/bin/nautilus-context.js \
  --root ~/.nautilus --query "项目规则" \
  --out .cursor/rules/nautilus.mdc
```

3. 记忆更新后重跑上面命令；或在对话里让 Cursor 调 `memory_context` 动态取。

注意：静态 rules 不会自动同步，动态工具调用最稳。
