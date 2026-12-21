# Qwen3 8B/9B 级合法蒸馏（QLoRA/DPO）操作手册

> 原则：只训练**你自己的**轨迹、环境结果、method/anti cards（见 `docs/LEGAL.md`）；不使用 Claude/Anthropic 输出。
> 口径：135M 实验 holdout=0/10 = 只记住训练绑定，不证明泛化（见 `docs/ERRATA.md`）；DPO 4 对 = 管线 smoke test，不是效果结论。

## 0. 模型名与镜像（实测）

- **smoke 默认主用：`Qwen/Qwen3-8B`**（HF 镜像 200；`Qwen3ForCausalLM` dense，36 层 / hidden 4096 / 8 KV；与脚本七个 `target_modules` 完全匹配）。
- **注意：`Qwen/Qwen3.5-9B` 不是可直接用的 dense CausalLM**：config 为 `Qwen3_5ForConditionalGeneration`（VLM + hybrid attention，权重前缀 `model.language_model.*`，含 `linear_attn.*` 及仅 8 层 `self_attn.*`）；当前 `AutoModelForCausalLM` + 7 个 target_modules 未验证可加载/命中，**不要作为默认 smoke**，需 transformers≥5 + VLM 适配 + 补 target_modules 后再试。
- 已确认 404 的名字：`Qwen/Qwen3-9B`、`Qwen/Qwen3.5-9B-Instruct`、`Qwen/Qwen3-8B-Instruct`，不要再用。
- 下载：`$env:HF_ENDPOINT="https://hf-mirror.com"`（直连 HF 易 502/超时）；或用 ModelScope。

## 0.1 环境与显存账（RTX 4060 Ti 16GB）

- **显存账（Qwen3-8B 4bit NF4、1024、b1、ga16、bf16、GC）**：4bit 线性层约 3.5–3.7 GB + PEFT 转 fp32 的 embedding/lm_head 约 5 GB + LoRA/GC/激活；静态约 **8.6 GB**，训练峰值粗估 **11–13 GB**（16 GB 卡余量 2–4 GB）。以 `report.hardware.peakAllocatedGB` 实测为准；`--no-4bit` 的 bf16 权重 16.38 GB，**不能**作为 16GB 的 OOM 回退。先用 `max_len=1024 / batch=1 / grad_accum=16`；不要贸然 2048 或 batch 2。
- 必开：`gradient_checkpointing` + `paged_adamw_8bit` + `bf16`；默认 **max_seq_len=1024 / batch=1 / grad_accum=16** 跑通，再升 2048、batch 1–2、grad_accum 8–16。
- 工具链：LLaMA-Factory 或 Unsloth（Unsloth 在 4060 Ti 上更省显存/更快）；默认 SDPA 即可，Windows 下不建议开 `--flash-attn`。
- 训练脚本已内置：4bit NF4、grad checkpointing、paged AdamW 8bit（`--optim adamw_torch` 可退）、bf16、SDPA/FA 切换、prompt mask（`DataCollatorForSeq2Seq` 保留 assistant-only labels）。本机已装 Python 3.12.10；CUDA torch 尚在下载。

## 1. 导出与冻结 holdout（先冻结，再训练）

```bash
node bin/nautilus-memory-export.js ...   # 或 MCP memory_export({async:true}) / HTTP /memory/export
node bin/nautilus-distill.js --export ~/.nautilus/exports/<ts> --out ./distill-data --holdout 0.15
```

产物：

- `train.jsonl`：唯一允许训练脚本读取的数据；
- `holdout.jsonl` + `holdout.sha256` + `holdout.meta.json`：**开训前冻结并哈希存档**；
- `manifest.json`：含 `holdout.sha256`/`frozenAt`/`count`。

规则（脚本已强制）：

- `train_qlora.py` 只接受 `train.jsonl`，`train_dpo.py` 只接受 `preference.jsonl`；basename 含 `holdout`/`eval` 或与冻结 `holdout.sha256` 哈希相同直接拒绝；`train.sha256` / `preference.sha256` 不一致（被改名/篡改）也拒绝；
- 混合 evidence 的卡只要任一 evidence 命中 holdout 会话即归入 holdout，不进入 train/preference（`holdout.meta.json` 的 `holdoutCardIds`/`holdoutSessions` 是唯一口径）；
- `eval_qa.py` 是唯一读取 holdout 的脚本，**fail-closed**：必须存在 `holdout.sha256` / `holdout.meta.json` / `manifest.json` 的哈希且三者一致、与文件 SHA 一致，否则退出；开发期非冻结 eval 才可显式加 `--allow-unverified-eval`；
- `eval_anticard.py` 只对答案 token 计 loss，并支持 `--forbid train.jsonl --forbid holdout.jsonl --forbid preference.jsonl` 校验任务不重叠；
- 训练期间不改代码；先 smoke run（1 epoch）出 `report.json`，再谈调参。

注意：**数字代号/事实绑定类**（如 `X-001`）最容易被背下来；135M 的 holdout 0/10 就是教训。holdout 必须按事实/任务切分，不能与 train 共享题面。

## 2. QLoRA（9B smoke）

```bash
python distill/train_qlora.py \
  --model Qwen/Qwen3-8B \
  --train distill-data/train.jsonl \
  --out out/qwen3-8b-smoke \
  --epochs 1 --smoke --max-len 1024 --batch 1 --grad-accum 16
```

前置：`train.jsonl` 行数 ≥ `2 × grad_accum`（ga=16 时至少 32 行，48 行→3 个 optimizer step）；`--smoke` 强制 1 epoch、warmup=0、logging_steps=1；空数据或不足 2 个 step 会直接退出。输出 `report.json` 包含：`smoke`、`steps`（必须 >0）、`trainRows`、`trainLoss`、`lossLog`（来自 `trainer.state.log_history`）、`config{maxLen,batch,gradAccum,fourBit,optim,bf16,gradientCheckpointing,attn,targetModules(sort list),promptMasked}`、`hardware{gpu,vramTotalGB,peakAllocatedGB}`、`holdoutReadByTrainer:false`、`seconds`。

## 3. DPO（不加载第二个 9B）

```bash
node bin/nautilus-distill.js --export ~/.nautilus/exports/<ts> --out ./distill-data --preference
python distill/train_dpo.py \
  --model Qwen/Qwen3-8B --data distill-data/preference.jsonl \
  --out out/qwen3-8b-dpo --steps 8 --grad-accum 4 --beta 0.1 --max-len 1024 --smoke
```

- **参考模型 = 同一份模型关闭 adapter**（`policy.disable_adapter()` + `no_grad` 预算 reference logprob），显存不翻倍；
- **logprob 用序列和（标准 DPO）**、fp32 log_softmax、prompt/answer 分开编码拼接、chat template + `enable_thinking=False`；末组梯度累积按实际组大小归一；
- `beta` 从 **0.1** 起小步试；`--smoke` 只证明管线连通（report.json 标注 `smoke:true` 与“不得据此宣称效果”）；`--smoke` 默认把 steps 上限压到 8。

## 3.1 Windows 16GB 显存 paging 注意（1024 条实跑）

- 在 RTX 4060 Ti 16GB + WDDM 上，4bit QLoRA 的 PyTorch caching allocator 预留池会涨到 ~15.9GB 并触发共享内存 paging（GPU util 看似 100%，但每步从 ~17s 慢到 3–5min）。
- `train_qlora.py` 已内置 `EmptyCudaCacheCallback`：每个 optimizer step 后 `torch.cuda.empty_cache()`；1024 条实跑 64 steps = 16–17s/it（1127s），trainLoss 0.4327，peakAllocatedGB 14.66。
- 若仍显存贴顶，可降低 `max-len`（会截断长样本，需记录条数）或减少 batch；训练期间不要占用 GPU。

## 4. 评测与 anti-card 专项

```bash
# holdout 命中（会校验 holdout.sha256）
python distill/eval_qa.py --model Qwen/Qwen3-8B --adapter out/qwen3-8b-smoke \
  --eval distill-data/holdout.jsonl --out eval_holdout.json --load-4bit --max-new 64

# anti-card 重犯率验证（独立验证集：task / anti / wrong / right）
python distill/eval_anticard.py --model Qwen/Qwen3-8B --adapter out/qwen3-8b-smoke \
  --data distill-data/anticard-eval.jsonl --out eval_anticard.json --load-4bit \
  --forbid distill-data/train.jsonl --forbid distill-data/holdout.jsonl --forbid distill-data/preference.jsonl
```

`eval_anticard.py` 输出 `beforeAccuracy / afterAccuracy / recidivismDrop`：
`before = P(loss(right) < loss(wrong))`，`after = 注入 anti-card 后同指标`；`recidivismDrop > 0` 才说明 anti-card 降低了已知坑偏好。这是整套设计里最缺证据的一环，**单独一组验证，不混入 holdout**。

## 5. 并行/异步与路由（设计要求）

- **采集并行**：多 Agent/session 并行写 journal（SQLite WAL + `busy_timeout=5000` + namespace 隔离；已加 4 进程×25 条并发测试）。
- **导出异步**：`memory_export`/`journal_export` 传 `async:true` → 返回 `jobId`；`job_status`/HTTP `/jobs/:id` 轮询；导出在 `worker_threads` 执行，不阻塞事件循环；默认并发 2。
- **训练并行**：按 expert/领域拆多个 LoRA，GPU 上排队/并行（本手册给单卡 smoke；多卡/多 LoRA 用 LLaMA-Factory 或自写 launcher，共享 `holdout.sha256` 与 gate）。
- **评测并行**：eval 任务队列 + 统一 gate（`holdout` 必须哈希校验；anti-card 独立组）。
- **路由**：小专家处理重复任务，大模型处理新任务（以评测 gate 通过为前提）。
- **在线闭环**：只把“环境验证通过”的轨迹（status=ok 且证据可复现）进下一轮，不做无验证自训练。

## 6. 本机准备（待办）

- 安装 Python 3.11/3.12 与 CUDA 版 PyTorch；`pip install transformers peft datasets accelerate bitsandbytes trl`（Unsloth 可选：`pip install unsloth`）。
- 下载 `Qwen/Qwen3-8B`（注意许可与显存/磁盘）；先 `--max-len 1024 --smoke` 跑 1 epoch，检查 `report.json` 再把 `max-len` 升到 2048。
- 本机已确认：NVIDIA GeForce RTX 4060 Ti 16GB 可用，但 Python 运行时缺失（Windows Store 占位），因此 9B smoke 目前是**环境阻塞项**，脚本、哈希门控与报告格式已就绪。
