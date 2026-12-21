# Nautilus LoRA Studio（v0.12.0）

> 语言：**简体中文** | [English](LORA-STUDIO.en.md)  
> README：[中文](../README.md) · [English](../README.en.md)

**本地、可离线、高自由度的 LoRA / QLoRA 微调工作台**，随 nautilus-mcp 一起发布。
界面是纯本地网页（`127.0.0.1:7860`，Python 标准库 HTTP 服务，无 CDN、无外部前端依赖），训练仍走
`distill/train_qlora.py`，数据仍受 `train.jsonl + train.sha256` 守卫，评估仍走 strict holdout 脚本。

> 一句话：把「选模型 → 看数据 → 调参 → 预检 → 训练 → 看日志/report → 严格评测 → 比较运行」
> 这些命令行流程，变成一个有中英日西界面、有 20+ 新功能与 20+ 新按钮的本地工作台。

![LoRA Studio](../lora-studio/screenshot.png)

## 启动

```bash
# 来自 npm / GitHub 包（Node 20+；Python 3 + torch/transformers/peft/datasets/bitsandbytes 需自行安装）
nautilus-lora --open
# nautilus-lora --port 7860 --host 127.0.0.1 --python /path/to/python
# 或直接运行仓库：
python lora-studio/app.py --port 7860 --open
```

- 默认地址：**http://127.0.0.1:7860/**
- Windows 也可双击 `lora-studio/start_lora_ui.cmd`；桌面快捷方式名为「LoRA微调界面」。
- `nautilus-http` 的 Web 面板新增了 **`/lora` 302 跳转** 与顶部「LoRA Studio ↗」入口（`NAUTILUS_LORA_URL` 可改目标地址）。
- `--python` / `NAUTILUS_PYTHON` 可指定解释器；npm 不会替你自动安装 PyTorch 等 Python 依赖。
  界面右上/环境徽章会显示 torch/transformers/peft/datasets/bitsandbytes 是否可用，缺什么一目了然。

## 界面能力（vs v0.11 首个 LoRA Studio：新增 26 项）

| # | 新功能 | 说明 / 入口 |
|---:|---|---|
| 1 | **4 语言界面** | 简体中文 / English / 日本語 / Español；右上语言下拉，`?lang=en` 可直接分享，选择写入 localStorage；主要标签、状态、按钮、弹窗均有多语言 |
| 2 | **本地模型自动发现** | 扫描 `models/`、HF cache、LM Studio、**Ollama `/api/tags`** 与 `NAUTILUS_MODEL_DIRS`；自动区分 HF 可训练底模与 Ollama 仅推理模型（当前发现 Qwen3.5-9B + 2 个 Ollama 模型） |
| 3 | **模型体检** | `模型体检`：model_type、architectures、context、vocab、hidden、layers、dtype、tokenizer、文件清单、量化/auto_map/上下文警告；支持 Qwen3.5 的 `text_config` 嵌套配置 |
| 4 | **数据体检** | `数据体检`：sha 与 `train.sha256` 一致性、非法 JSON、缺 user/assistant、`####` 终答数、重复题面、**与 holdout 题面重叠**、字符长度/平均 token 估算 |
| 5 | **数据集构建器** | `新建数据集`：每行 JSON（messages 或 user/assistant）或 `user ||| assistant`；可选追加 strict `####` 提示、同名覆盖；自动写 `train.jsonl` + `train.sha256`，马上可训练 |
| 6 | **内置参数预设** | 快速试跑（默认）/ 16GB 安全 / 轻量经济 / 长上下文 2048 / 短跑 32 steps；`应用预设` 一键写入表单 |
| 7 | **自定义预设** | `保存为预设` / `删除预设`，落盘 `lora-studio/presets.json`（内置预设不可删） |
| 8 | **额外 CLI 参数** | `额外 CLI 参数` 自由透传（如 `--no-4bit --flash-attn`），但不能覆盖 `--model` / `--train` / `--out`（防止绕过数据守卫） |
| 9 | **预检（dry-run）** | `预检` 走 `/api/validate`：不启动 GPU 的情况下校验模型/数据/sha/参数、估算 optimizer steps、给出上下文/显存风险提醒 |
| 10 | **命令预览 & 复制命令** | 表单改动实时刷新即将执行的 `train_qlora.py` 命令；`复制命令` |
| 11 | **复制配置 JSON** | `复制配置` 把当前模型/数据/参数/标签/额外参数复制为 JSON |
| 12 | **配方导出 / 导入** | `导出配方` 下载 JSON，`导入配方` 选择文件恢复整套表单（含模型、数据、参数） |
| 13 | **运行标签** | `Run label`（≤80 字符）写入 meta 并在最近运行中显示，便于比较 |
| 14 | **训练队列** | 有 run 运行时 `加入队列` 排队；当前 run 完成/失败后自动开始下一个；`清空队列`；显示队列与等待数量 |
| 15 | **载入历史配置** | 最近运行每行 `载入配置`，整个表单恢复成那次的参数/数据/模型 |
| 16 | **运行对比** | 勾选 2 个 run → `对比所选`：配置差异、report 指标差值、strict eval 并排显示 |
| 17 | **删除 run** | 每行 `删除`（确认；保护运行中/评测中的 run），删掉 adapter、日志、report |
| 18 | **下载日志** | `下载日志` 拉完整 `train.log`（不是只截 UI 的 180 行尾巴）并保存到本地 |
| 19 | **下载 report.json** | report 卡片内 `下载 report.json` |
| 20 | **打开输出目录** | `打开输出目录` 调系统文件管理器定位 `runs/<id>/`（Windows/macOS/Linux） |
| 21 | **严格终答评测集成** | 对某个 adapter 直接 `运行评测`：调内置 `eval_strict.py`；默认 holdout 路径自动填、可改路径/`max_new`/`limit`；显示 strictHit、hashHit、百分比、耗时、错误日志；`停止评测` |
| 22 | **复制评测命令** | `复制评测命令` 得到等价的 eval_strict 命令，可在终端复现 |
| 23 | **OOM 安全降配** | `OOM 安全降配` 一键把 max_len=512 / grad_accum=32 / batch=1，降低显存峰值 |
| 24 | **GPU / 磁盘 / 环境面板** | GPU 使用率、显存、温度、CUDA 名；磁盘剩余、runs 体积；Python 与 torch/transformers/peft/datasets/bitsandbytes/train/eval 徽章；`刷新` 可重扫状态 |
| 25 | **键盘快捷键** | `Ctrl+Enter` = 开始微调；`Esc` = 关闭弹窗；输入框内 Enter 不刷新页面 |
| 26 | **进度解析防误报** | 只认 Trainer 的 `s/it` tqdm 行并**显式排除 `Loading weights:`**；不会把 153/427 加载进度误当成 153/427 训练步 |

另外：`nautilus-lora` CLI、`nautilus-http /lora` 跳转、Web 面板入口三个平台集成项；`app.py` 带 `--version`、`--port 0`（测试随机端口）。

### 新按钮（≥10；实际 23 个常驻按钮 + 3 个建集按钮 + 每行 2 个操作按钮）

- 模型区：`刷新模型库`、`模型体检`
- 数据区：`数据体检`、`新建数据集`
- 预设区：`应用预设`、`保存为预设`、`删除预设`、`OOM 安全降配`
- 命令区：`复制命令`、`复制配置`、`预检`、`导出配方`、`导入配方`
- 主要动作：`加入队列`
- 监控区：`刷新`、`下载日志`、`打开输出目录`、`下载 report.json`
- 评测区：`运行评测`、`停止评测`、`复制评测命令`
- 运行表：`对比所选`、`清空队列`，每行的 `载入配置` / `删除` / `日志`
- 建集弹窗：`保存并选择` / `插入示例` / `取消`

## 多语言

- 右上语言下拉：简体中文（默认）、English、日本語、Español；也支持 `http://127.0.0.1:7860/?lang=en`。
- 首次打开按 `navigator.language` 自动选；选择持久化在 localStorage。
- 中文 / English 为完整的主界面本地化；日本語 / Español 覆盖导航、区标题、按钮、状态、队列、评测、弹窗主文案，长尾动态消息回退英语。
- 后端校验错误同时包含中英（如 `训练数据不存在 / training data not found`）。

## 训练与数据守卫

- 界面只调用 `distill/train_qlora.py`（v0.11.0-rc.13，含 `EmptyCudaCacheCallback`），不修改训练脚本、不读评估集。
- `/api/validate`/`/api/start` 会先复算 `train.sha256`；不匹配、不是 `train.jsonl`、不是本地 HF 目录都会被拒绝。
- 1 epoch 自动用 `--smoke`（写 report.json）；>1 epoch 用 `--epochs`（warmup 5）。
- `额外 CLI 参数` 不能出现 `--model` / `--train` / `--out`。
- 输出：`lora-studio/runs/run-YYYYMMDD-HHMMSS/`，包含 adapter、`report.json`、`train.log`、`meta.json`（+ 评测的 `strict_eval.json`）。
- 数据体检会拿相邻的 `review_lead_9b_data/eval/holdout.jsonl` 等候选做**题面精确重叠**检查（只读）。

## 限制（诚实声明）

- 这是 **LoRA 微调界面**，不是聊天/推理界面；没有 chat playground、多模态训练、全量微调或 DPO UI。
- 训练仍为 `train_qlora.py` 的 4-bit QLoRA；不支持中途 checkpoint / 断点续训（Trainer 没保存 checkpoint，停止会丢失该 run）；没有自动 OOM 重试（只有 OOM 安全降配按钮）。
- 队列是**内存队列**，服务重启会丢失（不会自动恢复正在跑的训练）；同一时间仅一个训练 run；评测时要停下 GPU 训练（互相拒绝）。
- 严格评测默认挂 `eval_strict.py`：它要求 eval 目录旁有 lead 冻结的 `holdout.sha256` / `manifest.json` / `holdout.guard.json`；普通任意 JSONL 不能直接评测（安全设计）。没有这些文件的干净安装里，评测会给出失败日志，不会伪造结果。
- 没有自动下载模型/安装 Python 依赖；npm 包只带 UI 与代码。
- 日本語 / Español 是主界面级翻译，不是法律级完整本地化。
- **9B 微调效果：仍未证明正向**。此前的严格 60 条评测里，fine-tuned adapter 低于 base（base 90%，1024 adapter 85%，train_big 80%）。界面不改变这个结论，也不应被用来宣称 "效果已达成"。

## 文件

```
lora-studio/
  app.py            标准库 HTTP 服务 + 训练/队列/评测/数据/模型/预设 API
  index.html        单文件界面（内联 CSS/JS/I18N，无 CDN）
  eval_strict.py    严格终答评测（从 review_lead_9b_data 复制）
  start_lora_ui.cmd Windows 双击启动
  datasets/demo-mini/   示例小数据（2 条，自测用）
  presets.json      用户自定义预设（初始不存在）
  runs/             每次 run 输出（默认 runtime 创建；GitHub 包不带旧 run）
bin/nautilus-lora.js  CLI（找 Python → 启动 app.py）
test/lora-studio.test.js  CLI/HTTP/API 测试
```

## 自检

```bash
cd nautilus-mcp-0.11
node --test test                 # 96/96
node --test test/lora-studio.test.js   # 3/3
python lora-studio/app.py --version    # 0.12.0
python -m py_compile lora-studio/app.py lora-studio/eval_strict.py
npm pack --dry-run               # 查看发布包内容
```

实际检查记录（2026-12-21）：

- 全量 `node --test test` **96/96 pass**（原 93 + LoRA Studio 3）；`http` / `mcp` / `sqlite` 无回归。
- LoRA Studio UI 测试：启动真实 app.py（随机端口）、bootstrap/state、模型体检、数据体检、数据集构建器（JSONL + `user|||assistant`）、`train.sha256` 校验、预检/受保护参数、preset 保存/删除、错误守卫。
- 真浏览器：Edge 打开 http://127.0.0.1:7860/；中文与 English 截图；读取 accessibility tree 确认最近运行、按钮、帮助卡片、状态正常。
- 真实 GPU：快速 1-step 训练 run（`max_steps=1`，用于 UI 冒烟）走 UI 的 `/api/start` 成功；队列 A→B 自动接力成功；strict eval `limit=1` 走 `/api/eval/start` 成功（耗时 51s，strictHit 0/1；仅验证链路）。
- 所有改动在 `nautilus-mcp-0.11` 源码；版本 `0.12.0`；发布包见 `github-release/`。

## 相关

- 数据/评测的 9B 负面结果：`docs/NEGATIVE-RESULT-9B-20261216.md`
- 训练脚本：`distill/train_qlora.py`
- 旧 CLI 训练说明：`distill/QLORA-9B.md`
