> 历史归档：本文件记录 0.6–0.10 阶段的验证；工具数量/模型名/测试数以当前 README、CHANGELOG（0.11.0-rc.2）为准。

# Nautilus 跨框架版：最终实验与能力报告

日期：2026-12-12  
版本：0.8.0  
定位：跨框架、模型无关的记忆/治理层 + 经验蒸馏管线

## 1. 已交付能力

| 能力 | 状态 | 证据 |
| --- | --- | --- |
| 同一目录导出七件套 | ✅ | `facts/sft/trajectories/agent-sft/method-cards/anti-cards/report.json` |
| method-card / anti-card | ✅ | 单元测试 + 恢复轨迹测试 |
| 路径复现 | ✅ | `nautilus-replay --session` 输出每步工具/参数/observation/error/lesson |
| Claude Code 自动 journal | ✅ | `nautilus-claude-hook` 测试 + 真实写入 |
| 导出安全过滤 | ✅ | eval/secret/duplicate/provenance 过滤 |
| 经验蒸馏管线 | ✅ | `nautilus-distill` + `train_qlora.py` + `eval_qa.py` |
| 正反卡配对 | ✅ | `buildPreferenceSet` + `preference.jsonl` |
| 协议加密 / 审批 | ✅ | AES-256-GCM + request/approve/read 测试 |
| 26 个 MCP 工具 | ✅ | `tools/list` 实测 |
| 官方 MCP SDK | ✅ | 1.32.2 tools + resources |
| Claude Code 2.1.341 | ✅ | save + recall，数据库 verified |
| 测试 | ✅ | **62/62** |

## 2. 蒸馏实验（135M CPU 冒烟）

**先说最难看的：事实 SFT 的 holdout 是 0/10，只证明记住了训练绑定，不证明泛化。真正有信号的是行为三步序列与 anti-card。**

| 实验 | 结果 | 结论 |
| --- | --- | --- |
| 20 条数字代号事实 | base 0/20 → adapter **10/20 精确**，holdout 0 | 小模型能学简单绑定 |
| 16 条英文随机词 | 100 步 0/16 | 容量不足，不能硬吹 |
| 行为三步序列 | seen 8/8；holdout **12/12** 覆盖 | 学到过程模板，能泛化 |
| 行为 + 停止条件 | seen **8/8**、holdout m20–m23 **4/4** exact | 前三步准确，第 4 步是过度生成 |
| anti-card 教训 | seen 8/8、holdout 4/4 覆盖 | 避坑规则可泛化 |
| method/anti preference | base 4/4、adapter 4/4 | 当前配对太容易，不能证明偏好训练 |

## 3. 不能发布的说法

- ❌ “达到 Claude 级蒸馏效果”
- ❌ “随机事实也能记住”
- ❌ “任何模型都有效”
- ❌ “蒸馏 Claude 输出是合法的”
- ❌ “Cursor / Cline 已验证”

## 4. 法律边界

Anthropic 条款禁止未经书面许可用其服务训练/开发模型。  
本项目只训练**用户自有轨迹**：prompt、代码、环境返回、method/anti cards；不训练 Claude 输出。  
详见 `docs/LEGAL.md`。

## 5. 复现

```bash
# 1) 导出
curl -X POST http://127.0.0.1:8787/memory/export

# 2) 构建数据集 + 偏好对
node bin/nautilus-distill.js --export ~/.nautilus/exports/<ts> --out ./data --preference

# 3) CPU 冒烟
python distill/train_qlora.py --model HuggingFaceTB/SmolLM2-135M-Instruct \
  --train ./data/train.jsonl --out ./adapter --max-steps 60 --max-len 64 --no-4bit

# 4) 评测
python distill/eval_qa.py --model <base> --adapter ./adapter --eval ./data/eval.jsonl --out eval.json
```

## 6.0 安全与治理（v0.10.0）

- 协议密文 v2：per-namespace key + AAD（namespace+protocolId）+ 12 字节随机 nonce；
- rekey 是全量重加密（新 salt/base key），不是 KEK 轮换；
- `--enforce-governor`：Nautilus 代理调用超预算返回 429/isError；
- MCP `--tool-profile lean|default|full`；
- SQLite/WAL 单写者边界；多租户需 PostgreSQL/服务队列。

## 6. 生产建议

- 事实/偏好：优先 RAG + `memory_context`，不要指望 135M 记住；
- 方法卡/行为：用 7B–9B QLoRA，脚本已就绪；
- 每版必须过评测门控，holdout 不进训练；
- 不追求“复制 Claude”，追求“复制你自己的过程”。

## 7. 包内容

发布目录：`/sdcard/dsh/release/nautilus-mcp-0.10.0/`

- `nautilus-mcp-0.10.0.tgz`
- `nautilus-mcp-0.10.0-src.tar.gz`
- `nautilus-mcp-0.10.0.zip`
- `SHA256SUMS`
- `docs/`、`distill/`、`examples/`

## 8. Round 20 安装包复现

在 `nautilus-mcp-0.8.0` 安装目录中完整跑通：

```text
memory_save + journal_log(error→edit→ok) + memory_export
→ 7 个文件：facts/sft/trajectories/agent-sft/method-cards/anti-cards/report.json
→ nautilus-distill --preference → preference.jsonl（1 对）
→ nautilus-replay --session s1 → ok=true，三步含 error/lesson/observation
```

说明：安装包不是“只有源码能跑”，导出、蒸馏数据构建、路径复现都能在安装后的包里复现。

## 9. 追加：困难偏好对 DPO

- 训练 8 对，held-out 4 对（m8–m11）；
- 120 步，lr 1e-4，beta 0.1，reference 缓存；
- train preference 8/8；held-out preference 3/4 → **4/4**；
- margin 0 → 约 34。

这证明“正反卡偏好训练”在这组小数据上有效，但 4 对评测样本太小，不能外推。
