# Nautilus LoRA Studio · local fine-tuning workbench (v0.12.0)

> Language: **English** | [简体中文](README.md)  
> Full guide: [English](../docs/LORA-STUDIO.en.md) · [中文](../docs/LORA-STUDIO.md)

A local, offline-friendly, high-freedom LoRA / QLoRA fine-tuning UI. Pure Python stdlib HTTP server + a single HTML file.
Training goes through `../distill/train_qlora.py`; data is guarded by `train.jsonl + train.sha256`; evaluation uses `eval_strict.py`.

![screenshot](screenshot-en.png)

## Start

```bash
# recommended from package root
node bin/nautilus-lora.js --open
# or directly
python lora-studio/app.py --port 7860 --open
```

Default: http://127.0.0.1:7860/ . On Windows, double-click `start_lora_ui.cmd`.
Requires Python 3 + torch/transformers/peft/datasets/bitsandbytes (npm does not install Python deps).
Use `--python` or `NAUTILUS_PYTHON` to choose an interpreter.

## Languages

Top-right selector: **简体中文 / English / 日本語 / Español** (stored in localStorage; `?lang=en` also works).
zh/en are fully translated; ja/es cover the main UI and fall back to English for long-tail dynamic messages.

## 26 new features (vs the first v0.11 UI)

1. 4-language UI
2. Model library auto-discovery (local / HF cache / LM Studio / Ollama / env)
3. Model inspector (architecture, context, vocab, layers, tokenizer, warnings)
4. Dataset health (sha, parse, duplicates, `####`, holdout overlap, length estimate)
5. Dataset builder (JSONL or `user ||| assistant`, auto sha)
6. 5 built-in presets
7. Custom preset save/delete (`presets.json`)
8. Extra CLI args (cannot override `--model/--train/--out`)
9. Preflight / dry-run (without touching GPU)
10. Live command preview + copy command
11. Copy config JSON
12. Recipe export/import
13. Run labels
14. Queue (auto-start next) + clear
15. Load config from a historical run
16. Compare two runs (config/metrics/eval)
17. Delete run
18. Download full `train.log`
19. Download `report.json`
20. Open output folder
21. Strict-eval integration (`eval_strict.py` + result/errors/stop)
22. Copy eval command
23. OOM-safe preset
24. GPU / disk / environment badges + refresh
25. Keyboard shortcuts (`Ctrl+Enter` start, `Esc` close dialog)
26. Progress parse excludes `Loading weights:` false positives

New buttons: 23 persistent + 3 dataset-builder + 2 per-row actions (+ log link); see [docs/LORA-STUDIO.en.md](../docs/LORA-STUDIO.en.md).

## Layout

```
lora-studio/
  app.py             stdlib HTTP server (model/data/training/queue/eval API)
  index.html         single-file UI (inline CSS/JS/I18N, no CDN)
  eval_strict.py     strict final-answer eval (needs frozen holdout guard files)
  datasets/demo-32/  32-row demo dataset
  presets.json       custom presets (optional)
  runs/              runtime outputs (no old runs in the GitHub release)
  screenshot.png     Chinese UI screenshot
  screenshot-en.png  English UI screenshot
```

## Limitations

- Not a chat/inference UI; no chat playground, DPO UI, multimodal, full fine-tuning.
- No mid-run checkpoint/resume; stopping a run loses it. Queue is in memory and lost on server restart.
- Eval and training are mutually exclusive on the same GPU; strict eval needs holdout guard files or it fails loudly.
- 9B effect still not proven positive: earlier strict 60-row eval base 90%, 1024 adapter 85%, train_big 80%; the UI does not imply otherwise.

Full feature table, screenshots, checks: `../docs/LORA-STUDIO.en.md`.
