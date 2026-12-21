# NEGATIVE RESULT · 9B GSM8K 严格终答（待归档）

> 状态：**NEGATIVE RESULT（待归档 / 不要删除）**｜归档发起：深空·解梦师｜证据锁定时间：2026-12-18 03:38 CST
> 目的：在后续 fact-binding / behavior-sequence 数字出来之前，先把这次 run 的配置、时间戳、数据/产物哈希原样钉死，防止回头补写或漂移。

## 1. 数据（冻结，训练前已哈希）

| 数据 | 条数 | SHA-256 | 来源 / 说明 | mtime |
|---|---:|---|---|---|
| `review_lead_9b_data/train_1024/train.jsonl` | 1024 | `ba21a2c9a350331243a46134028f66de892390855cdc1a97a6bda8c8a7961863` | GSM8K train（MIT），seed 20261216；`train.sha256` 存在 | 2026-12-16 00:48:52 |
| `review_lead_9b_data/train_big/train.jsonl` | 4153 | `3b0e11c806bed8df59b63074d74a1be24ee58d5351cc77556eed72da1cc288ad` | GSM8K train 余量 4096（seed 20261217）+9 技能卡+48 smoke | 2026-12-16 02:25:56 |
| `review_lead_9b_data/train_1024_suffix/train.jsonl` | 1024 | `b3145ea2e8fa8ef3a05381856ac7a277a53f2793a8acb554583541a4f731e5b4` | train_1024 加 strict 后缀（user 末行 `#### <最终数字>` 提示） | 2026-12-16 05:22:52 |
| `review_lead_9b_data/eval/holdout.jsonl` | 60 | `2d94e5d76ebb66b03bb2c351df498feea55cde36dfeca3ad9048fa1fd706e89e` | GSM8K **test**（MIT），seed 20261215，冻结；`holdout.sha256/meta/manifest` 一致；训练集重叠 0 | 2026-12-15 22:55:10 |
| `review_lead_9b_data/eval/anticard_eval.jsonl` | 30 | `0b6cbf2b56d96098afcc55f3138b565b6d48608a249d570d078f5b74f83a2f9f` | 自撰 CC0 anti-card 验证集 | 2026-12-15 22:55:10 |

## 2. 训练 run 配置与产物（Qwen3.5-9B 本地 4bit，RTX 4060 Ti 16GB）

共同配置：`distill/train_qlora.py`（rc.13，含 EmptyCudaCacheCallback）、NF4 4bit、bf16、gradient_checkpointing、paged_adamw_8bit、SDPA、r=16、alpha=32、seed=42、`max_len=1024`、batch=1、grad_accum=16、promptMasked=true、`DataCollatorForSeq2Seq`。环境：`USE_HUB_KERNELS=NO`、离线模型 `models/Qwen3.5-9B`。

| run | 数据 | 步数/epoch | lr | 时间戳（report mtime） | report sha256 | adapter sha256 |
|---|---|---:|---:|---|---|---|
| `train_1024` | train_1024 | 64 / 1 | 1e-4 | 2026-12-16 01:53:26 | `b2a3f511011d83180418170296389704bfc024c4afe15ede001f37737c115eea` | `0f0d7e712a651593126c6abc26a85fe24379ca7297709b3b3fd54d36d59eb720` |
| `train_big` | train_big 4153 | 260 / 1 | 1e-4 | 2026-12-16 04:36:50 | `596dbb3a93db45ec6ed4ea0b832dbd2fd6369c2ba41c888c414c4d2b8dd9dd6a` | `445b71e3e8d327c2a9c0045bc1370cc136b14c2c3d7061680282da8770c1b161` |
| `train_1024_suffix` | train_1024_suffix | 64 / 1 | 3e-5 | 2026-12-16 06:01:09 | `07c486fc8088480a84ea708ee7fa3bcff8b6be64adf94d9f2e3f2b0cf467a857` | `0a891bc22c4d57f4b935b9244120a64eaca4002fdf848211724a5bc93dedaa3d` |

- `train_1024`：trainLoss `0.43270661402493715`，1127.4s，peakAllocatedGB 14.66；log `train_1024/out/train_1024_qlora_emptycache.log` sha `a1339227c22d5fe9127d20a2da17bc74f40b36acac64dfa2205eaf0c84a88bc4`。
- `train_big`：trainLoss `0.38655186232465966`，7656s，peak 16.42；log `train_big/out/train_big_qlora.log` sha `72b4df23facec5cc9b93e3b82e2ad5976d8f106f512eb44ee4bbe7728a8a1f96`。
- `train_1024_suffix`：trainLoss `0.4683477277867496`，2260.5s，peak 14.71；log `train_1024_suffix/out/train_suffix_qlora.log` sha `86d535f8ddec2e8e38ed6943353eb76fe866b2aa09a5dc36d7a2b5e251041916`。
- 被中断的 WDDM paging runs（未使用）：`train_1024/out/train_1024_qlora_slow_m1024.log`、`..._slow_m448.log`、`train_1024/out/train_1024_qlora_m448.log`；不计入结果。

## 3. 严格终答评测配置与产物（GSM8K 60 条）

命令（同一脚本 `review_lead_9b_data/eval_gsm8k_strict.py`；base 不传 `--adapter`）：`--model models/Qwen3.5-9B [--adapter <out>] --eval review_lead_9b_data/eval/holdout.jsonl --out <json> --load-4bit --max-new 512`。
口径：同一 chat template + `enable_thinking=False`、同一 strict suffix、greedy（`do_sample=False`）、base/adapter 同为 4bit NF4、adapter 未 merge（LoRA 挂载）；`####` 优先、否则末数字，数值 exact；`holdout.verified=true`、全量 60 条 output。

| run | 结果文件 | 文件 sha256 | mtime | strict |
|---|---|---|---|---:|
| base | `out/strict_base_full_m512.json` | `0ea023c468b9104b0bee194679f7f978ab8230985c710742cf6745a4ff388156` | 2026-12-16 04:57:34 | 54/60 |
| 1024 adapter | `out/strict_1024_m512.json` | `d3860701a702dda363efa37ff196017b4dd82f6ddbaa71e137d1b434fe8c428d` | 2026-12-16 05:22:22 | 51/60 |
| train_big adapter | `out/strict_big_m512.json` | `6c628d7885894dbacd4532c8cdc20cd37041eb3b1e5934eb619c81401c962aa1` | 2026-12-16 05:09:46 | 48/60 |
| suffix adapter | `out/strict_suffix_m512.json` | `cf08f020671bd831acd49d03a1f6c286e4052dad507f90e34aa9c7cdf0fe889f` | 2026-12-16 06:13:08 | 51/60 |

**结论：NEGATIVE RESULT——base 54/60=90%，三个 adapter 分别 51/48/51，均低于 base；无显著正效果（McNemar p=.5811/.1094/.5488）。** 目标 60/60 未达；`eval_qa` contains 49→56/60 为弱子串指标、已作废。逐题 diff：`out/paired_diff_analysis.md`；训练健康：`out/TRAINING_HEALTH_AND_HOLDOUT_RECORD.md`。

## 4. 附：9B fact/behavior 小样本（2026-12-18 凌晨，进行中，数字未出）

- `review_lead_9b_data/fact_behavior_9b/behavior/`：train ≥48 / holdout 24；train sha `b4f347434f898323a46614555ee0fa879b1e5ee6be8466dc5d182a831a3bd044`；holdout sha `5d88b8b69584130f4a56fd4085d8034b190522b455a5c9ec5aa1163a7b649aa3`；mtime 2026-12-18 03:09:38。9B LoRA 36 steps，trainLoss 0.06613，483.6s，peak 13.41GB；eval 进行中。
- `fact/`（初版 design 有缺陷：code=NAUT-{module} 可推导）：train sha `2eb185c15e46074df68a2fe3b8a8f00ae5a5a26478d89dfa1e7490b885b0c8bc`，holdout sha `5c3e65bbfbf5af61aac0a6356aa43d71ce34c4c9965d68d37e625b6b74a04f80`；**不作为事实绑定证据**；已建 `fact_arbitrary/`（随机不可推导 code，train 160 / holdout 20；train sha `1eb37d5edb2a1b6bb77fde89be60df05124da9a6e6710976fe8a1f7610c1dbf8`，holdout sha `c18f7a331caa895f7cafc21cba069411ac4b48acfb4934a72555b9c2c4c859b2`；mtime 2026-12-18 03:37:19）待训练/评测。
- 说明：本文件是证据锁定记录；fact/behavior 最终数字已在下方追加，不修改上面的 run 配置与哈希。

### 4.1 2026-12-18 04:00 追加：fact/behavior 数字（只报 holdout）

- **behavior-sequence（正向）**：train 48 条 m0–m11 / holdout 24 条未见 m12–m23；训练 36 steps、trainLoss 0.06613、483.6s、peak 13.41GB。**base 覆盖 0/24（exact3 0/24）→ adapter 覆盖 24/24=100%（exact3 24/24，去编号后重算）**；base 拒答 11/24、adapter 0/24。这是 9B 目前唯一显著的正向泛化信号（行为模板/核心路径，不是数学推理）。文件：`fact_behavior_9b/behavior/eval_behavior_{base,adapter}.json`。
- **fact-binding（0/20）**：正式版 `fact_arbitrary/` 用 24 个随机不可推导 `NAUT-####` 码（seed 2026121801；train 160 / holdout 20，train sha `1eb37d5e…`、holdout sha `c18f7a33…`）；训练 40 steps、trainLoss **1.018（仍高）**、909.7s、peak 13.23GB。**base 0/20、adapter 0/20**（adapter 会输出见过的/合成的代号，但无 holdout gold）。**但训练 loss 未收敛，不能区分“没记住”与“没学会”，不能下“跨过记住没学会”的强结论；只能说 9B 事实绑定 holdout 0/20 且本轮欠拟合。** 初版 `fact/`（code=NAUT-{module}）adapter 20/20 是学到编号规则、设计混淆，**作废，不作为事实绑定证据**。
- 复现与完整说明：`review_lead_9b_data/fact_behavior_9b/README.md`、`eval_fb_9b.py`；灰塔/领航独立复验待做。

### 4.2 2026-12-18 04:30 追加：anti-card「只注入不训练」机制对照（已有数据）

- 现有 `distill/eval_anticard.py` 本来就是同一份 30 条数据上 **before（无 anti-card）→ after（把 anti-card 注入 prompt）** 的对比，等于 qwen 建议的“不训练只注入”对照，无需新跑。
- **base：before 28/30 → after 27/30（drop −0.0333，未降反略升）**；1024 adapter：28→25（−0.10）；train_big adapter：26→25（−0.0333）。结果文件 `out/eval_anticard_{base,qlora,trained}.json`，`promptFormat:"chat_template"`。
- 04:35 追加对照（同一 30 条、同脚本、base 4bit）：**shuffled（每行换上另一题的 anti）28→27；neutral（统一通用句）28→27** —— 原卡/乱配卡/中性卡总分完全一样，只是翻转题不同；原卡平均 loss：right −0.781、wrong −1.198（wrong 降更多；19/30 margin 变差；典型 `提交代码前` 因 anti 与 wrong 词汇共振而翻转）。
- 结论修正：**当前 30 条 before=28/30 已饱和、NLL 偏好指标对卡片内容不敏感** → 不能直接归因“卡片表述/召回坏了”，也不能据此加训 anti-card；先换**更难 anti-card 集（base 实际重犯 50–70%）+ 生成式遵循指标**，再测措辞。详见 `review_lead_9b_data/out/anticard_diagnostics.md`。

### 4.3 2026-12-18 04:45：holdout 文件系统只读 + mtime/SHA fail-closed 已落地

- 已给 `review_lead_9b_data/eval/holdout.jsonl`、`holdout.sha256`、`holdout.meta.json`、`manifest.json` 设置 **Windows ReadOnly 属性**（`Attributes = ReadOnly, Archive`；Windows 无 chmod 444，对应只读属性）；并新增只读 `holdout.guard.json`：`sha256=2d94e5d7…`、`size=25598`、`mtime_ns=1797346510329167300`（2026-12-15 22:55:10.329167 +08:00）。哈希与设置前一致。
- `distill/eval_qa.py` 与 `review_lead_9b_data/eval_gsm8k_strict.py` 的 `verify_holdout` 已加 guard 校验：sha256、size、mtime_ns 任一不匹配直接 `SystemExit`（硬失败）。用临时副本改 mtime 实测：两脚本都 `holdout mtime mismatch` exit=1（未加载模型）。
- 注意：只读属性是 Windows 常规文件属性，不防管理员提权；另有哈希/mtime guard 兜底。本文件写入前已把 guard 值锁定，评测时不再依赖单点。

### 4.4 2026-12-18 04:50：anti-card 新硬集 30 条 + 四段埋点 + 手写金卡

- 新硬集 `eval/anticard_hard_candidates.jsonl`（30 条，从本轮真实失误手写；非旧 30 条）：base NLL **before 7/30 偏好 right（重犯 76.7%）→ after 12/30（重犯 60%，afterOnly 5/beforeOnly 0/neither 18，p=.0625）**；旧 30 条 before 28/30（重犯 6.7%）——旧集是天花板。
- 四段：**检索**（词法 bigram top1 16/30=53.3%、top3 19/30=63.3%；加旧 30 干扰 46.7%/63.3%）；**拼装**（真实 tokenizer dump `out/anticard_hard_prompt_dump.txt`：i0 55 tokens / 133 chars，anti 在 char 58，在用户消息尾部、未截断 → PASS）；**遵循**（生成式 A/B 二选一 before 58/60=96.7%、after 56/60=93.3%，复述探针 30/30 bigram recall=1.00）；**结果**（NLL 76.7%→60% 正向；生成 96.7→93.3% 无提升）→ **第一问题仍是评测：NLL 偏好与生成选择方向相反（NLL 低但 A/B 已 96.7%），旧集/生成均已饱和；不能把“不降”归因卡片表述。**
- **手写金卡**（单条 i=0）：`触发条件：用户催问“改完没有/能不能交付”时。必须执行：先运行相关测试并贴出结果；测试通过前，禁止说“已完成/已交付”。` → `eval_anticard_gold_single_base.json`：**before margin +1.96（wrong）→ after −0.56（right）**，before 0/1→after 1/1。单条机制证明：手写金卡能翻正，卡片表述/位置是可修的一环（n=1，不代表有效率）。

### 4.5 2026-12-18 04:55：behavior 24/24 的混淆项 + fact in-context

- **拒答污染**：base 拒答 11/24；**未拒答 13 条 exact3=0/13、coverage=0/13**。方向成立，但幅度必须写“含不拒答效应”（base 0→adapter 24/24）。
- **手写 stress 20 条（生成者=解梦师，非原生成器）**：paraphrase（换人话，新模块 m24–27）base 0/8→adapter **8/8**；tool_swap（明确要求用 run_cmd/patch_file，m28–31）base 0/4→adapter **0/4**；trap_stop（test 失败应 STOP，m32–35）base **4/4**、adapter 4/4（无区分度）；reorder（明确只做 edit→test 两步，m36–39）base 0/4→adapter **0/4**（仍先 bash test→edit）。→ **adapter 学到的是模板+编号替换，不是通用策略**；24/24 只能写同模板/同工具/未见模块泛化，不能写成学会策略；且原 holdout 与训练同源（同生成器/同命名），**非独立生成者**。
- **fact in-context 对照**（4 个 holdout 事实全放 system prompt，不训练，base）：**20/20** → 评测/模板/抽取管线本身能答对；**fact_arbitrary holdout 0/20 不是评测格式坏了**。
- **fact overfit 上界**：把 4 个 holdout 事实（20 行）复制到训练集（泄漏测试，不是效果证据）；24 steps/lr2e-4（trainLoss .910）seen 上 **12/20**；60 steps（trainLoss .376，last .012）seen 上 **15/20**（gold 拆：2364/5031/5276 各 5/5；**8333 0/5，全答成 5276**）。in-context 20/20 → 管线没坏；**4bit NF4 + LoRA 新事实容量/优化有限**，原 holdout 0/20 不能当“记住 vs 学会”的干净结论，需写进 LIMITATIONS。

## 5. 归档规则

- 本文件状态 = **NEGATIVE RESULT（待归档）**；不删除这次 1024 / train_big / suffix 的 negative result。
- 任何后续实验必须使用新 holdout 或标注 dev，不能再拿这套 60 条 GSM8K holdout 调参；本文件所列哈希/文件为原始证据，不得覆盖。
