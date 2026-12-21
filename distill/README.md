# Experience Distillation（经验蒸馏）

> 不训练 Claude 的输出。训练**你自己**的任务轨迹、环境结果、method/anti cards。
>
> Anthropic 条款禁止未经书面许可用其服务训练模型，本项目默认遵守：
> 不把 `claude-output` / `anthropic-output` 当训练数据。详见 `docs/LEGAL.md`。

## 流程

```text
Claude Code / 任意客户端
  → journal hook 记录 tool/args/observation/error
  → memory_export 导出六件套
  → nautilus-distill 切 train/eval
  → train_qlora.py 训练学生模型
  → eval_qa.py 跑记忆/方法卡评测
  → 过门控才部署
```

## 1. 导出

```bash
# 面板按钮，或：
curl -X POST http://127.0.0.1:8787/memory/export
```

同一目录应包含：

```text
facts.jsonl
sft.jsonl
trajectories.jsonl
agent-sft.jsonl
method-cards.jsonl
anti-cards.jsonl
```

## 2. 构建数据集

```bash
node bin/nautilus-distill.js --export ~/.nautilus/exports/<ts> --out ./distill-data
```

产出 `train.jsonl`、`eval.jsonl`、`manifest.json`。

## 3. 训练

16GB GPU（Qwen3-8B 4bit 示例；详见 `QLORA-9B.md`）：

```bash
python distill/train_qlora.py \
  --model Qwen/Qwen3-8B \
  --train distill-data/train.jsonl \
  --out out/qwen9b-nautilus --smoke --epochs 1 --max-len 1024
```

CPU 冒烟（小模型，仅验证流程）：

```bash
python distill/train_qlora.py \
  --model HuggingFaceTB/SmolLM2-135M-Instruct \
  --train distill-data/train.jsonl \
  --out /tmp/adapter --max-steps 20 --max-len 256 --no-4bit
```

## 4. 评测

```bash
python distill/eval_qa.py --model <base> --adapter out/qwen9b-nautilus \
  --eval distill-data/holdout.jsonl --out eval.json --load-4bit
```

指标：命中率、样例、逐条输出。训练/评测题必须按事实切分，评测题不能进训练集。
`eval_qa.py` 会先校验 `holdout.sha256`（fail-closed）；训练脚本禁止读取 holdout/eval。9B QLoRA/DPO 的 4bit/显存/DPO 参考模型/anti-card 专项见 `QLORA-9B.md`。

## 5. 门控

- 记忆命中率提升；
- 通用集不下降；
- 每成功题 token 不升高；
- 不过门控就回滚。

## 数据来源白名单

- ✅ 用户自己的 prompt / 代码 / 笔记 / 记忆；
- ✅ 环境返回：测试、编译、API 响应、日志；
- ✅ 用户确认的 method/anti cards；
- ✅ 许可允许蒸馏的开源教师模型。
- ❌ Claude/Anthropic 输出、思维链；
- ❌ 未授权第三方模型输出；
- ❌ 评测集泄漏。
