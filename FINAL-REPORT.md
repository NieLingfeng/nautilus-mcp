# Nautilus 跨框架版（路线 C）— 最终交付报告

日期：2026-12-11

## 交付物

- 源码：`/sdcard/dsh/nautilus-multiframe/`
- 发布包：`/sdcard/dsh/release/nautilus-mcp-0.6.0/`
  - `nautilus-mcp-0.6.0.tgz`
  - `nautilus-mcp-0.6.0-src.tar.gz`
  - `nautilus-mcp-0.6.0.zip`（52 个文件）
  - `SHA256SUMS`、README、ROADMAP、CHANGELOG、docs、examples
- 测试结果：`TEST-RESULT.txt`

## 能力清单

| 能力 | 实现 |
| --- | --- |
| 核心记忆 | JSONL + SQLite/WAL、分级、去重、脱敏、搜索 |
| MCP | tools 26 个、resources、instructions |
| HTTP | 20+ 端点（记忆/上下文/群聊/方案/协议/governor/journal/policy） |
| 群聊 | 房间、作者、证据、namespace |
| 方案投票 | 选项、覆盖票、计票 |
| 受保护协议 | request/approve/read、审计、AES-256-GCM、主密码轮换 |
| 治理 | governor 预算、policy_check 完成即停/委派闸门 |
| 训练导出 | facts/sft/trajectories/agent-sft |
| 面板 | 记忆搜索/编辑/删除/导出、协议审批、群聊、governor |
| 迁移 | DSH memories + task-journal 导入 |
| 适配 | Claude Code、官方 MCP SDK、LangGraph、OpenAI Agents 示例；Cursor/Cline 配置 |

## 验证证据

1. 单元/集成测试：**52/52 PASS**。
2. 安装包：MCP `tools/list` 返回 **26 个工具**；HTTP `/health` → `{"ok":true,"namespaces":["default"]}`。
3. 官方 `@modelcontextprotocol/sdk` 1.32.2：tools + resources 通过。
4. 真实 Claude Code 2.1.341：`claude mcp add` → ✔ Connected；会话挂载 27 个 `mcp__nautilus__*`；
   `ENABLE_TOOL_SEARCH=false` 下完整 save + recall，装后 0.6.0 包落库验证：
   `{"total":1,"byTier":{"verified":1}} ["v0.6.0 final e2e"]`。

## 已知限制

- Cursor / Cline / Claude Desktop 未在真实客户端验证（配置与验证清单已给）；
- 自动注入依赖 `memory_context` 工具或静态 rules；
- `policy_check` 只是建议，不自动拦截；
- 协议主密码丢失不可恢复；
- 未做多用户权限/限流。

## 校验和

```text
d24538847f4cc5a4de37452eb88b2d81da2a537470b1be01bcbeac5d2be0d6eb  nautilus-mcp-0.6.0.tgz
7631c017323838f446610cc41077ae6cc4539786bb782f0e6b14b237ca3462d9  nautilus-mcp-0.6.0-src.tar.gz
e634a3566626fedd36193ee270f477b4004b98d3ba22f6dd818322997707e4a4  nautilus-mcp-0.6.0.zip
```
