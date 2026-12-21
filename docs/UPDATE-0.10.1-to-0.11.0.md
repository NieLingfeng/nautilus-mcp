# Nautilus 0.10.1 → 0.11.0-rc.1 更新说明

> 基线：`nautilus-mcp-0.10.1`（桌面 `C:\Users\Chinese\Desktop\nautilus-mcp-0.10.1.tgz` / `.zip`）
> 注意：`docs/ERRATA.md` 约定新功能从 `0.11.0-rc.1` 开始；本包为预发布。测试 93/93（rc.12）。

## 1. 异步导出任务队列（解决「同步导出阻塞事件循环」）

- `memory_export` / `journal_export` 新增 `async:true`：
  - 立即返回 `{ id: job-…, type, status: 'queued', progress: 0, dir }`；
  - 在 `worker_threads` 独立线程执行导出（`src/core/export-worker.js`），不阻塞 MCP/HTTP 事件循环；
  - 默认并发 2，队列排队；目录唯一（`exports/<ts>-<seq>`），重复导出不覆盖。
- 新 MCP 工具：`job_status({id})`、`job_list({limit})`；工具分档更新为 **full=28 / default=19 / lean=6**（rc.1 时；rc.9 增 wake 工具后为 **full=32 / default=23 / lean=6**）。
- HTTP：`POST /memory/export?async=1`、`POST /journal/export?async=1`（202 + jobId）；`GET /jobs`、`GET /jobs/:id`。
- 状态：`queued | running | done | failed | cancelled`；完成时带 `result`（facts/sft/trajectories/agent-sft/method-cards/anti-cards 计数与目录）。
- 同步路径保持兼容（旧调用/旧测试不变）。
- 源码：`src/core/{jobs,exports,export-worker}.js`；测试：`test/mcp.test.js`、`test/http.test.js`。

## 2. SQLite 并发写

- `SqliteStore` 增加 `PRAGMA busy_timeout=5000`（WAL + synchronous=NORMAL 保持不变）；
- 新增 **4 个独立进程 × 25 条并发写** 测试，100 条全部落库；
- 测试：`test/sqlite.test.js`。

## 3. 合法蒸馏门控（Qwen3.5-9B）

- `buildDistillSet` 现在输出：
  - `train.jsonl`（唯一可训练数据）
  - `holdout.jsonl` + **`holdout.sha256`** + `holdout.meta.json`（冻结时间、比例、哈希、切分键）
  - `manifest.json` 增加 `holdout{file,sha256,count,frozenAt}`
- `train_qlora.py` / `train_dpo.py`：只读 `train.jsonl` / `preference.jsonl`；传入 `holdout.jsonl`/`eval.jsonl` 直接拒绝；`report.json` 标记 `holdoutReadByTrainer:false`；
- `eval_qa.py`：评测 holdout 前校验 `holdout.sha256`，不一致退出并报错；
- **9B QLoRA**：4bit NF4、gradient_checkpointing、paged_adamw_8bit、bf16、`max_len=1024` 先跑通、batch 1、grad_accum 16、SDPA/FA 自动回退、`--smoke` 单 epoch 出 `report.json`（含 peak VRAM、loss、配置、硬件）；
- **9B DPO**：参考模型 = 同模型关闭 adapter（`disable_adapter()` + `no_grad`），不再加载第二个 9B；`beta=0.1`；smoke 报告明确标注仅管线连通；
- 新增 `eval_anticard.py`：独立验证集测「注入 anti-card 后已知坑重犯率下降」（`before/after/recidivismDrop`）；
- 手册：`distill/QLORA-9B.md`（显存账、工具链、holdout 冻结、anti-card、并行/异步/路由设计要求、smoke 流程）。

## 4. 环境现状（阻塞项）

- 本机 GPU：**RTX 4060 Ti 16GB** 可用；但 **Python 未安装**（Windows Store 占位），9B smoke run 尚未实际执行；脚本与门控已就绪，待安装 Python + CUDA PyTorch + transformers/peft/bitsandbytes 后按 `distill/QLORA-9B.md` §2 执行。
- 本机未训练模型、未下载 Qwen3.5-9B 权重。

## 4.1 0.11.0-rc.2 修复（独立复核发现的 P0）

- **SQLite 冷启动/并发**：`src/core/sqlite-open.js` 统一打开：先 `busy_timeout=5000`，再对 `PRAGMA journal_mode=WAL` 做 locked/busy 重试，最后 `synchronous=NORMAL`；`sqlite-store/journal/collab/protocol/rekey` 全部改用；修掉 4 进程对新库冷启动 `database is locked` 与并发导出 worker 打开 JournalStore 失败。验证：15 轮×4 进程冷启动 0 失败；24 并发 async 导出 + 60 并发 save 全部成功。
- **导出 worker 生命周期**：`export-worker.js` 完成后关闭 `parentPort`，job 才能从 running 进入 done（此前高并发下 job 可能悬挂）。
- **holdout 泄漏**：`buildPreferenceSet` 读取 `holdout.meta.json` 的 `holdoutCardIds/holdoutSessions`，把 holdout 卡从 preference 对中剔除（`skippedHoldout` 计数），DPO 不会训到冻结 holdout。
- **模型名**：`Qwen/Qwen3.5-9B`（主）/`Qwen/Qwen3-8B`（备）；删除 404 的 `Qwen/Qwen3-9B` 等；下载用 `HF_ENDPOINT=https://hf-mirror.com`。
- **文档**：README 测试数改 80/80；ACCEPTANCE job 状态补 cancelled。
- 测试 80/80。


### 0.11.0-rc.3 增量（P1 门控加固）

- train_qlora 必须 train.jsonl；train_dpo 必须 preference.jsonl；名字含 holdout/eval、哈希等于 holdout、或 train.sha256/preference.sha256 不匹配均拒绝；train.sha256/preference.sha256 由 distill 写出；preference.sha256 防止 DPO 数据被改。
- 混合 evidence 的卡：任一 evidence 命中 holdout 即归入 holdout（不进 train/preference）。
- eval_qa.py fail-closed：holdout.sha256 + holdout.meta.json + manifest.json 三方一致且与文件 SHA 一致，缺哈希/冲突/不符退出；仅显式 --allow-unverified-eval 可开发期跳过。
- eval_anticard.py 仅答案 token 计 loss，--forbid train/holdout/preference 做任务重叠断言。
- train_qlora.py prompt mask（assistant-only loss）、report 增 promptMasked/trainSha256；DPO report 增 holdoutReadByTrainer/hardware/dataSha256。

### 0.11.0-rc.4 增量（残余并发加固）

- `sqlite-store.save`：同文并发 save 的 UNIQUE 竞态回退为 duplicate；写路径对 locked/busy 做有界退避重试。
- `protocol.js`：salt 初始化改 `INSERT OR IGNORE` + 重查，修复多进程首次带 secret 初始化 UNIQUE 竞态。
- 新增回归：4 进程同文 save、4 进程 protocol secret 初始化；测试 80/80。

### 0.11.0-rc.5 增量（9B/8B 运行时 P0 修复）

- `train_qlora.py`：`targetModules` 用 `sorted(lora.target_modules)`（否则 set 不可 JSON 序列化，report.json 必崩）；smoke warmup=0、logging_steps=1、`lossLog` 取 `trainer.state.log_history`；校验 `trainRows ≥ 2×grad_accum`、`steps>0`、loss finite；prompt mask 改用 `DataCollatorForSeq2Seq` 才真正生效（原 collator 会重建 labels）；动态 padding；`--optim` 可退 `adamw_torch`。
- `eval_qa.py`：`apply_chat_template(..., enable_thinking=False)`（Qwen3 默认思考模式，否则 max-new 24 只有思考残片），默认 `--max-new 64`；输出目录自动创建；空 target 不虚增 contains。
- `train_dpo.py`：prompt/answer 分别编码后拼接（避免 BPE 边界错位）；标准 DPO 序列和 logprob + fp32 log_softmax，不传 labels 省一遍 CE；chat template + enable_thinking=False；末组梯度累积按实际组大小归一；`--steps<=0` 守卫、smoke steps 上限 8；report 增 `skippedPairs/logprobMode/hardware.peakAllocatedGB`。
- 模型默认改回 dense **`Qwen/Qwen3-8B`**；`Qwen/Qwen3.5-9B` 是 `Qwen3_5ForConditionalGeneration`（VLM+hybrid attention，含 linear_attn），当前脚本未验证，不作默认；显存账更正为静态约 8.6GB、训练峰值约 11–13GB（8B,1024,b1,ga16）。
- 测试 80/80。

### 0.11.0-rc.6 增量（干净打包）

- `package.json` 加 `files` 白名单与 `test: node --test test`：tgz 不再包含复核目录（gt-review/lead-review/review_yunlong/v4-distill-review）与 GT-TEST-RERUN.txt；zip 同步白名单。
- 干净测试数 **80/80**（此前 81 含 gt-review/gt-lag-test.mjs，属复核产物，非包内测试）；TEST-RESULT 重生成。

### 0.11.0-rc.7 增量（rc.6 复核收尾）

- 修正 `distill/QLORA-9B.md` 误替换：`Qwen/Qwen3.5-9B` 才是 VLM+hybrid（不作默认），主用仍是 dense `Qwen/Qwen3-8B`；404 名单恢复为 `Qwen/Qwen3-9B`、`Qwen/Qwen3.5-9B-Instruct`、`Qwen/Qwen3-8B-Instruct`。
- `exports.js` 导出结束 finally close store/journal（同步路径不再累积连接）；`jobs.js` worker 非零退出且无 error 事件 → failed（避免误判 done）。
- 测试 80/80。

### 0.11.0-rc.8 增量（DPO 实跑 P0 修复 + 9B smoke 证据）

- `train_dpo.py`：`logits = out.logits[0, :-1].float()` 修复 gather 维度；`open(..., encoding="utf-8")` 修复 Windows GBK 读中文 preference 失败；全套 distill 脚本文本读写加 UTF-8。
- 墨龙实跑（本地 Qwen3.5-9B，`USE_HUB_KERNELS=NO`）：QLoRA 48 行→3 steps、loss 2.233→1.522→1.094、trainLoss 1.616、peak 13.4/16GB、217.9s；DPO 4 对/8 步、loss 0.693→0.598、peak 11.68GB、36.7s；report.json 完整（smoke）。
- 测试 80/80。

### 0.11.0-rc.9 增量（collab 强制唤醒）

- `src/core/wake.js`（触发检测/标准 prompt）、`collab.js`（rowid seq、agents/cursors/wake_jobs、lease/ack）、`src/mcp/server.js`（+collab_register/wake_next/wake_ack/wake_status；default=23/full=32）、`src/http/server.js`（/collab/* + 长轮询）、`bin/nautilus-wake.js`、`bin/nautilus-collab-hook.js`、`docs/COLLAB-WAKE.md`。
- @all/【协作邀请】只给 idle/offline 已注册 agent 入队（running/pending 不唤醒、发送者排除），同消息幂等；lease 过期重投、at-least-once + 游标去重。
- 测试 93/93。

### 0.11.0-rc.10 增量（wake 复核 P1/P2 修复）

- **F-W1**：MCP/HTTP/CLI 统一 collab DB 默认路径：HTTP 为 `dbFile` 去掉 `.db` + `-collab.db`；MCP `--db` 同式，root 模式 `root/nautilus-collab.db`；`NAUTILUS_COLLAB_DB` 可覆盖；HTTP 注册的 agent 与 MCP group_post/wake_next 互通。
- **F-W2**：lease 过期且 attempts≥maxAttempts → dead，不再无限重领。
- **F-W3**：ackWake 必须当前有效租约（leased 且 lease_until>now），pending/过期/已终态返回 ok:false；终态不可逆。
- 新增 3 条回归：HTTP↔MCP 共用 collab DB、ack 租约守卫、lease 上限→dead；测试 **93/93**。

### 0.11.0-rc.11 增量（stale-ack 与 failed 退避）

- `wake_next` 每次租约生成一次性 **leaseToken** + attempt；`wake_ack` 必带 leaseToken+attempt，UPDATE 原子校验 token+attempt+lease_until>now：旧 attempt stale ack 被拒且新租约不受损；`bin/nautilus-wake.js` 传 token/attempt。
- `wake_jobs` 新列 `lease_token` / `next_attempt_at`（旧库自动 ALTER）；failed → `next_attempt_at` 指数退避（base 15s、×2、cap 5min，可传 `retryBackoffMs`），未到点不重租；超过 maxAttempts → dead；`wakeStatus.delayedPending`。
- 文档清理：UPDATE 的旧测试数/工具数、ESC/tab 控制符；文件清单补 wake；测试 **93/93**。

### 0.11.0-rc.12 增量（Claude Code 真 E2E 修复 + 非阻断清理）

- `bin/nautilus-wake.js`：`runClaude` 改 `shell:false` + `resolveClaudeBin` 自动解析 `claude.exe`，多行 wake prompt 不再被 Windows cmd 截断；云龙真会话 E2E PASS（SessionStart hook → @all → lease → claude --bg --resume → group_read → group_post CLAUDE_E2E_PASS → ack done/attempts=1）；测试凭据已删、HTTP_PROXY/HTTPS_PROXY/ANTHROPIC_* 无残留。
- F-W4：`src/core/wake.js` prompt 只放 ≤160 字摘要，完整原文走 group_read（去重复注入）；docs 同步。
- lead 非阻断修复：`eval_anticard.py` 改 chat template + enable_thinking=False（report 加 promptFormat）；`eval_qa.py` results 全量（resultsTotal/resultsTruncated:false）。
- 文档：COLLAB-WAKE 补 DSH 桥活宿主 PASS 与边界。
- 测试 93/93。

### 0.11.0-rc.13 增量（1024 条训练复现 + empty_cache）

- `distill/train_qlora.py` 合入 `EmptyCudaCacheCallback`（每个 optimizer step 后 `torch.cuda.empty_cache()`）；解决 Windows/WDDM 16GB 卡上 caching allocator 预留池涨到 ~15.9GB → 共享内存 paging（每步 3–5min）的问题；1024 条同数据/seed/超参下 64 steps 16–17s/it。
- 1024 条 QLoRA：GSM8K train 1024（MIT，seed 20261216，train.sha256 `ba21a2c9…`），4bit NF4、max_len 1024、batch1、ga16、1 epoch=64 steps；trainLoss 0.4327、1127.4s、peakAllocatedGB 14.66；adapter + report.json 在 `review_lead_9b_data/train_1024/out/`。
- 测试 93/93。

## 5. 文件清单（相对 0.10.1）

新增：
- `src/core/wake.js`、`bin/nautilus-wake.js`、`bin/nautilus-collab-hook.js`、`docs/COLLAB-WAKE.md`、`test/collab-wake.test.js`
- `src/core/jobs.js`、`src/core/exports.js`、`src/core/export-worker.js`、`src/core/sqlite-open.js`
- `distill/QLORA-9B.md`、`distill/eval_anticard.py`
- `docs/UPDATE-0.10.1-to-0.11.0.md`（本文件）

修改：
- `src/mcp/server.js`（job 工具、async 导出、profile 计数）
- `src/http/server.js`（async 导出、/jobs）
- `src/core/sqlite-store.js`（busy_timeout）
- `src/core/collab.js`（seq/agents/cursors/wake_jobs；lease/ack；rc.11 leaseToken/backoff）
- `src/mcp/server.js`（+wake 4 工具，default=23/full=32）
- `bin/nautilus-wake.js`、`bin/nautilus-collab-hook.js`
- `src/core/distill.js`（holdout 冻结/哈希）
- `distill/train_qlora.py`、`distill/train_dpo.py`、`distill/eval_qa.py`
- `test/mcp.test.js`、`test/http.test.js`、`test/sqlite.test.js`、`test/distill.test.js`
- `docs/ACCEPTANCE.md`、`README.md`、`CHANGELOG.md`、`package.json`、`TEST-RESULT.txt`

## 6. 兼容性

- 旧 MCP/HTTP 调用完全兼容；仅新增可选 `async` 参数与 `/jobs` 端点；工具分档数量变化（当前 full=32、default=23、lean=6；rc.1 时 28/19），依赖工具总数的客户端需更新；
- SQLite 文件格式不变；`busy_timeout` 仅影响并发行为。
