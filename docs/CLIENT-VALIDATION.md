> 历史归档：本文件记录 0.6–0.10 阶段的验证；工具数量/模型名/测试数以当前 README、CHANGELOG（0.11.0-rc.2）为准。

# 真实客户端验证记录

## Claude Code 2.1.341（Linux arm64，proot 容器内）

### 已通过的验证

1. 安装与注册：

```bash
claude mcp add -s user nautilus -- \
  node /ABS/bin/nautilus-mcp.js --root ~/.nautilus --db ~/.nautilus/nautilus.db
claude mcp list
# nautilus: ... - ✔ Connected
```

2. 会话级工具注册（真实客户端 transcript 证据）：

```text
deferred_tools_delta.addedNames 包含：
mcp__nautilus__memory_save / memory_recall / memory_context / memory_export
mcp__nautilus__group_post / group_read
mcp__nautilus__plan_create / plan_vote / plan_read
mcp__nautilus__protocol_* / governor_* / journal_* / policy_check
```

说明 Claude Code 成功完成 `initialize` + `tools/list`，并把 27 个工具挂进会话。

### 完整端到端验证（通过）

关闭 deferred tool search 后，真实 Claude Code 成功调用了 MCP 工具：

```bash
ENABLE_TOOL_SEARCH=false claude -p \
  "Call mcp__nautilus__memory_save with text='claude-code e2e memory', source='user'; then memory_recall query='claude-code e2e'" \
  --model claude-opus-5-5 --dangerously-skip-permissions
```

结果：

- 模型回复召回文本 `claude-code e2e memory`；
- 数据落库验证：`{"total":1,"byTier":{"verified":1}}`；
- transcript 里能看到 `mcp_instructions_delta`（server instructions 被注入）与 memory_save 调用。

### 为什么默认 ToolSearch 模式没调起来

Claude Code 2.1.341 默认把 MCP 工具作为 **deferred tools**，需要模型先
`ToolSearch("select:mcp__nautilus__memory_save")` 加载 schema；
本次用的中转模型 ToolSearch 返回空（模型侧工具搜索能力限制），不是 server 问题。
设置 `ENABLE_TOOL_SEARCH=false` 可绕过，MCP 工具会预加载并可直接调用。

### 复现命令

```bash
claude mcp list
claude -p "调用 mcp__nautilus__memory_save" --model <可用模型>
```

## 官方 MCP SDK 1.32.2

- `listTools` 26 个工具通过；
- `memory_save` / `memory_recall` / `memory_context` 通过；
- `resources/list` + `resources/read` 通过。

## 结论

| 层 | 状态 |
| --- | --- |
| MCP 协议 initialize/tools/resources | ✅ 官方 SDK + Claude Code 都通过 |
| Claude Code 注册与 Health Check | ✅ |
| Claude Code 模型实际调用 | ✅（ENABLE_TOOL_SEARCH=false 下完整 save+recall） |
| Cursor / Cline / Claude Desktop | 未验证（本机没有这些客户端） |
