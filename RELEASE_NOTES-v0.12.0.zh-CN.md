# Nautilus MCP v0.12.0 — LoRA Studio（中文发布说明）

> 语言：**简体中文** | [English](RELEASE_NOTES-v0.12.0.md)

本地、离线友好、高自由度的 LoRA / QLoRA 微调工作台，内置在 nautilus-mcp 中。
**中英日西 4 语言界面 · 26 项新功能 · 20+ 新按钮 · 保留数据守卫与诚实评测。**

## 亮点

**`nautilus-lora --open` → http://127.0.0.1:7860/**

- 本地模型库自动发现（本地 HF 目录、HF cache、LM Studio、Ollama）与模型体检；
- 数据体检（sha、格式、角色、重复题面、`####` 终答、holdout 重叠）与数据集构建器（`messages` JSONL 或 `user ||| assistant`，自动 sha）；
- 5 个内置预设 + 自定义预设、额外 CLI 参数、实时命令预览、复制配置、配方导入导出；
- 不占 GPU 的预检：校验模型/数据/sha/参数、估算 steps、上下文/OOM 提醒；
- 队列（自动接力）、运行标签、载入历史配置、对比两个 run、删除 run、下载日志/report、打开输出目录；
- 集成 strict 终答评测（`eval_strict.py`）、停止/复制评测命令、limit 小试；
- OOM 安全降配、GPU/磁盘/环境徽章、快捷键（Ctrl+Enter / Esc）；
- **4 语言**：简体中文 / English / 日本語 / Español（`?lang=en`，选择持久化）；
- `nautilus-http` 面板顶部「LoRA Studio ↗」与 `/lora` 302 跳转；
- 26 项新功能 + 23 个常驻新按钮（另加 3 个建集弹窗按钮 + 每行操作）。完整表：[docs/LORA-STUDIO.md](docs/LORA-STUDIO.md) / [English](docs/LORA-STUDIO.en.md)。

## 快速开始

```bash
npm install -g ./nautilus-mcp-0.12.0.tgz
nautilus-lora --open
# 或从源码树：
node bin/nautilus-lora.js --open
python lora-studio/app.py --port 7860 --open
```

Python 3 与 `torch / transformers / peft / datasets / bitsandbytes` 只在真正训练/评测时需要；
UI 服务本身只用标准库。npm 不会装 Python 依赖。

## 集成

- 新命令：`nautilus-lora`（`bin/nautilus-lora.js`）——找到 Python（或 `--python` / `NAUTILUS_PYTHON`），启动 `lora-studio/app.py`；
- `package.json` files 加入 `lora-studio/`；版本 0.11.0-rc.13 → **0.12.0**；
- HTTP `/lora` → `NAUTILUS_LORA_URL` 或 http://127.0.0.1:7860/（302）；
- Web 面板 header「LoRA Studio ↗」（指向 `/lora`）；
- 训练脚本与评测语义不变；数据守卫 `train.jsonl + train.sha256`、禁止 holdout/eval 名称；额外参数不能覆盖 `--model/--train/--out`。

## 检查（2026-12-21）

| 检查 | 结果 |
|---|---|
| `node --test test` | **96/96 pass**（93 原有 + 3 新 LoRA Studio） |
| 干净 npm 包解包测试 | 96/96 |
| Python | `py_compile` OK；真实 UI 服务/API 全部跑过 |
| 浏览器 | Edge 中英截图；accessibility tree 验证；「模型体检」弹窗成功； |
| GPU | 1-step QLoRA 经 UI `/api/start`；队列 A→B 自动接力；strict eval `limit=1` 经 `/api/eval/start` 验证 |
| 发布 | npm tarball + GitHub source zip/tar.gz + SHA256SUMS 已生成 |

> 9B 微调**效果仍未证明/为负**：strict 60 条 base 54/60 vs 1024 adapter 51/60 vs train_big 48/60。
> 界面不改变这一结论，也不能被引用为“效果已达成”。

## 已知限制

- 无 chat playground / DPO / 全量微调 / 多模态；无中途 checkpoint / 续训；
- 队列在内存，单 GPU，服务重启会丢；
- 严格评测要冻结 holdout guard 文件（sha + manifest + mtime/size guard），任意 JSONL 会拒绝；
- 日本語 / Español 主界面翻译，长尾动态文案回退英文；
- npm 不装 Python 依赖。

MIT · 见 [LICENSE](LICENSE) 与 [docs/LORA-STUDIO.md](docs/LORA-STUDIO.md)。
