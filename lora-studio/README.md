# Nautilus LoRA Studio · local fine-tuning workbench (v0.12.0)

> 语言：**简体中文** | [English](README.en.md)  
> 完整文档：[中文](../docs/LORA-STUDIO.md) · [English](../docs/LORA-STUDIO.en.md)

本地、可离线、高自由度的 LoRA / QLoRA 微调界面。纯 Python 标准库 HTTP 服务 + 单文件 HTML；
训练走 `../distill/train_qlora.py`，数据受 `train.jsonl + train.sha256` 守卫，评估走 `eval_strict.py`。

![screenshot](screenshot.png)

## 启动

```bash
# 推荐：从包根目录
node bin/nautilus-lora.js --open
# 或直接：
python lora-studio/app.py --port 7860 --open
```

默认 http://127.0.0.1:7860/ 。Windows 可双击 `start_lora_ui.cmd`。
需要 Python 3 + torch/transformers/peft/datasets/bitsandbytes（npm 不会自动装）。
`--python` 或 `NAUTILUS_PYTHON` 可指定解释器。

## 语言

右上角语言选择：**简体中文 / English / 日本語 / Español**（写入 localStorage；`?lang=en` 也可）。
中/英为完整翻译；日/西覆盖主界面，长尾动态文案回退英语。

## 26 项新增功能（相对 v0.11 第一版 UI）

1. 4 语言界面
2. 模型库自动发现（本地 / HF cache / LM Studio / Ollama / env）
3. 模型体检（架构、context、vocab、层数、tokenizer、告警）
4. 数据体检（sha / 格式 / 去重 / #### / holdout 重叠 / 长度估算）
5. 数据集构建器（JSONL 或 `user ||| assistant`，自动生成 sha）
6. 5 个内置参数预设
7. 自定义预设保存/删除（`presets.json`）
8. 额外 CLI 参数（不能覆盖 `--model/--train/--out`）
9. 预检 / dry-run（不启动 GPU）
10. 命令预览 + 复制命令
11. 复制配置 JSON
12. 导出/导入配方
13. 运行标签
14. 队列（自动接力）+ 清空
15. 从历史 run 载入配置
16. 对比两个 run（配置/指标/eval）
17. 删除 run
18. 下载日志（完整 train.log）
19. 下载 report.json
20. 打开输出目录
21. 严格评测集成（eval_strict.py + 结果/错误/停止）
22. 复制评测命令
23. OOM 安全降配
24. GPU / 磁盘 / 环境徽章 + 刷新
25. 快捷键（Ctrl+Enter 开始，Esc 关弹窗）
26. 进度解析防 `Loading weights:` 误报

新按钮：23 个常驻 + 3 个建集 + 每行 2 个操作（含日志链接），见 `../docs/LORA-STUDIO.md`。

## 布局

```
lora-studio/
  app.py              stdlib HTTP 服务（模型/数据/训练/队列/评测 API）
  index.html          单文件界面（内联 CSS/JS/I18N，无 CDN）
  eval_strict.py      严格终答评测（需要 eval 旁 holdout.guard.json 等冻结文件）
  datasets/demo-mini/ 2 行示例数据
  presets.json        自定义预设（可选）
  runs/               输出（runtime 创建；发布包不含旧 run）
  screenshot.png      中文界面截图
  screenshot-en.png   英文界面截图
```

## 限制

- 不是聊天/推理 UI；没有 chat playground、DPO UI、多模态、全量微调。
- 无中途 checkpoint/断点续训；停止正在跑的训练会丢该 run。队列在内存里，服务重启会丢。
- 评测与训练互斥（同一 GPU）；评测默认要求冻结 holdout 的 guard 文件，否则给出失败信息。
- 9B 微调效果仍未证明正向：此前 strict 60 条 base 90%、1024 adapter 85%、train_big 80%——界面不代表效果达成。

完整功能表、截图与自检：`../docs/LORA-STUDIO.md`。
