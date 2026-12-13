# Nautilus MCP — cross-framework memory layer

Model-agnostic, framework-agnostic memory + governance for AI agents.
Nautilus started as a DSH plugin; this repo extracts the useful part — **verified cross-session memory** — into a
core library and an MCP server that any MCP-capable client can use (Claude Code, Claude Desktop, Cursor,
Cline, Continue, custom agents).

## Why

LLMs forget between sessions. Nautilus remembers **verified** facts/preferences/rules and keeps guesses out:

- `verified` — user-stated, or evidence-backed (`memory_verify` with `evidenceRefs`)
- `corroborated` — reproduced multiple times
- `candidate` — inferred/guessed; **not returned by default**

## Quick start

```bash
# JSONL 后端（默认）
node bin/nautilus-mcp.js --root ~/.nautilus

# SQLite 后端（推荐，多客户端并发安全）
node bin/nautilus-mcp.js --root ~/.nautilus --db ~/.nautilus/nautilus.db --namespace my-project

# HTTP API（可选）
node bin/nautilus-http.js --db ~/.nautilus/nautilus.db --port 8787 --token secret --protocol-secret "your-master-secret"

# 打印 MCP 客户端配置
node bin/nautilus-config.js --root ~/.nautilus
```

HTTP 端点：`POST /memory/save|recall|search|verify`、`GET /memory/stats`、`DELETE /memory/:id`、`POST /context`、`POST /group/post`、`GET /group/read`、`POST /plan/create|vote`、`GET /plan/:id`、`POST /protocol/create|request|decide|read`、`GET /protocol/list|requests`、`POST /governor/tick|reset`、`GET /governor/status`、`POST /memory/export`、`GET /memory/list`、`POST /journal/log`、`GET /journal/list`、`POST /journal/export`、`POST /policy/check`、`GET /health`；
namespace 用 `x-nautilus-namespace` 头或 `?namespace=`；token 用 `Authorization: Bearer` 或 `x-nautilus-token`。

### Claude Code

```bash
claude mcp add nautilus -- node /ABS/PATH/bin/nautilus-mcp.js --root ~/.nautilus
```

### Claude Desktop / Cursor / Cline / Continue

Paste into the client's `mcpServers` config:

```json
{
  "mcpServers": {
    "nautilus": {
      "command": "node",
      "args": ["/ABS/PATH/bin/nautilus-mcp.js", "--root", "/home/you/.nautilus"]
    }
  }
}
```

## Tools

| Tool | 作用 |
| --- | --- |
| `memory_save` | 保存记忆；`source=user`/`verified=true` → verified，guess/inference → candidate |
| `memory_recall` | 按关键词召回 verified（默认不返回候选） |
| `memory_search` | 搜索；`includeCandidates=true` 时连候选一起返回并标 tier |
| `memory_verify` | 用 `evidenceRefs` 把候选升级为 verified |
| `memory_forget` | 删除 |
| `memory_stats` | 统计 |
| `memory_export` | 导出 facts.jsonl / sft.jsonl 到 `<root>/exports/<ts>/` |
| MCP resources | `nautilus://memory/<id>` 只读暴露 verified 记忆 |
| `group_post` / `group_read` | 跨框架群聊（房间、作者、证据） |
| `plan_create` / `plan_vote` / `plan_read` | 任务方案投票（同一 voter 覆盖旧票） |
| `protocol_*` | 受保护协议：列表只看标题，正文需 request + approve 才能读；设置 `NAUTILUS_PROTOCOL_SECRET` 后正文 AES-256-GCM 加密 |
| `governor_tick` / `governor_status` / `governor_reset` | 工具/墙钟预算；超预算返回 converge/stopped |
| `journal_log` / `journal_list` / `journal_export` | 决策日志与轨迹导出（trajectories/agent-sft） |
| `policy_check` | 跨框架策略：测试通过即停、预算收敛即停、<12 模块有规则时禁止委派 |

## Web 面板

启动 HTTP 后打开 `http://127.0.0.1:8787/`：
- 查看/搜索/删除记忆、保存记忆、一键导出训练集（记忆 + 轨迹）；
- 查看受保护协议、审批 pending 请求；
- 群聊读取/发送；
- governor 状态。

token 与 namespace 在页面顶部填写（存 localStorage）。

## 自动轨迹（Claude Code hook）

```bash
node bin/nautilus-claude-hook.js --root ~/.nautilus
```

配置见 [examples/claude-code.md](examples/claude-code.md)。每次工具调用写入 journal，`memory_export` 会产出 method/anti cards。

## 框架适配

`memory_context` 返回可直接拼进 system prompt 的记忆块：

```bash
node bin/nautilus-context.js --root ~/.nautilus --query "项目规则"
```

示例：
- [examples/claude-code.md](examples/claude-code.md)
- [examples/cursor.md](examples/cursor.md)
- [examples/langgraph.py](examples/langgraph.py)
- [examples/openai-agents.mjs](examples/openai-agents.mjs)

## 从 DSH 插件迁移

```bash
node bin/nautilus-import.js \
  --from ~/.dsh/nautilus/memories.jsonl \
  --to ~/.nautilus
```

- 旧记录没有 `tier` 的按 verified 处理；
- 默认跳过 `trace`（可用 `--include-traces`）；
- 自动去重、脱敏（`sk-*`、api key、token、密码）。

## 协议主密码轮换

```bash
node bin/nautilus-rekey.js \
  --db ~/.nautilus/nautilus-protocol.db \
  --old "old-secret" --new "new-secret"
```

- 旧库为明文时 `--old` 可留空，一键加密；
- 轮换后旧密码立即失效；
- 操作前请备份 db 文件。

## 设计

- 纯 ESM、无外部依赖；数据在本地 JSONL；
- 记忆记录：`id/layer/kind/text/tags/entities/confidence/source/tier/evidenceRefs/createdAt`；
- 搜索：英文词 + 中文 bigram，按命中率、tier、confidence 排序；
- 默认只注入 verified —— 宁缺毋滥。

## Roadmap

见 [ROADMAP.md](ROADMAP.md)。当前完成 Phase 0（核心库 + MCP + 迁移）、Phase 1（SQLite/WAL + namespace + HTTP API）与 Phase 2 的通用上下文层（memory_context + 框架示例）、Phase 3 的群聊/方案投票/受保护协议/governor、Phase 4 的 Web 面板（namespace/编辑/导出）、决策日志/轨迹导出、协议加密与主密码轮换、跨框架策略（完成即停/委派闸门），测试 50/50。

## 发布与安全

- [docs/RELEASE.md](docs/RELEASE.md)：发布说明、兼容矩阵、迁移
- [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)：各客户端配置与验证清单
- [docs/CLIENT-VALIDATION.md](docs/CLIENT-VALIDATION.md)：真实客户端验证证据
- [docs/GITHUB-RELEASE.md](docs/GITHUB-RELEASE.md)：GitHub Release 文案
- [docs/SECURITY.md](docs/SECURITY.md)：鉴权、协议加密、边界
- [CHANGELOG.md](CHANGELOG.md)

## 🧪 经验蒸馏（Experience Distillation）

不训练 Claude 的输出。训练**用户自己的**任务轨迹、环境结果、method/anti cards；Claude 只作为交互工具。
Anthropic 条款禁止未经书面许可用其服务训练模型，详见 [docs/LEGAL.md](docs/LEGAL.md)。

```text
journal hook → memory_export（七件套）
  → nautilus-distill（train/eval 切分）
  → distill/train_qlora.py（QLoRA）
  → distill/eval_qa.py（精确匹配）
```

小规模 CPU 实验（SmolLM2-135M，仅验证管线）：

| 任务 | 结果 |
| --- | --- |
| 20 条数字代号事实 | base 0/20 → LoRA 10/20 精确，holdout 0 |
| 随机英文词事实 | 135M 0/16（容量不足） |
| agent 三步工具序列 | seen 8/8、**holdout 12/12 覆盖**（m12–m23 未训练） |
| 困难偏好对 DPO | held-out preference 3/4 → **4/4**，train 8/8 |

```bash
node bin/nautilus-distill.js --export ~/.nautilus/exports/<ts> --out ./distill-data
python distill/train_qlora.py --model Qwen/Qwen3.5-9B-Instruct --train ./distill-data/train.jsonl --out ./adapter
python distill/eval_qa.py --model Qwen/Qwen3.5-9B-Instruct --adapter ./adapter --eval ./distill-data/eval.jsonl --out eval.json
```

结论：**方法卡/路径复现能泛化到未见模块；事实记忆取决于模型容量。135M CPU 只证明管线，9B 才是生产路径。**

## 发布边界

- [docs/FINAL-REPORT.md](docs/FINAL-REPORT.md)：最终实验与能力报告

- [docs/CLAIMS.md](docs/CLAIMS.md)：可发布 / 不可发布话术
- [docs/LEGAL.md](docs/LEGAL.md)：训练数据边界

## License

MIT
