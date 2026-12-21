# Nautilus MCP v0.12.0 — LoRA Studio

> Language: **English** | [简体中文](RELEASE_NOTES-v0.12.0.zh-CN.md)  
> Full UI docs: [English](docs/LORA-STUDIO.en.md) · [中文](docs/LORA-STUDIO.md)

> Local, offline-friendly, high-freedom LoRA / QLoRA workbench inside nautilus-mcp.
> 中英日西多语言界面 · 26 项新功能 · 20+ 新按钮 · 仍然坚持数据守卫与诚实评测。

## Headline

**`nautilus-lora --open` → http://127.0.0.1:7860/**

- Model library discovery: local HF dirs, HF cache, LM Studio, Ollama; model inspector.
- Dataset inspector (sha, parse, roles, duplicates, `####` finals, holdout overlap) and dataset builder
  (`messages` JSONL or `user ||| assistant`; auto `train.sha256`).
- 5 built-in presets + custom presets, extra CLI args, live command preview, copy config, export/import recipe.
- Preflight without touching the GPU: validate model/data/sha/args, estimate steps, warn about context/OOM.
- Queue (auto-starts next after a run completes), run labels, load config from history, compare two runs,
  delete run, download full log/report, open output folder.
- Integrated strict final-answer eval (`eval_strict.py`), stop/copy eval command, eval limit for pilots.
- OOM-safe downgrade, GPU/disk/environment badges, keyboard shortcuts (Ctrl+Enter / Esc).
- **4 languages**: 简体中文 / English / 日本語 / Español (`?lang=en` supported; selection persisted).
- `nautilus-http` panel gets a header “LoRA Studio ↗” and `/lora` 302 redirect.
- 26 new features and 23 persistent new buttons (+3 dataset-builder + per-run actions). Full table:
  [docs/LORA-STUDIO.md](docs/LORA-STUDIO.md).

## Quick start

```bash
npm install -g ./nautilus-mcp-0.12.0.tgz
nautilus-lora --open
# or, from this tree:
node bin/nautilus-lora.js --open
python lora-studio/app.py --port 7860 --open
```

Python 3 with `torch`, `transformers`, `peft`, `datasets`, `bitsandbytes` is required only for the
actual training/eval; the UI server itself is Python stdlib. npm does not install Python dependencies.

## Integration

- New bin: `nautilus-lora` (`bin/nautilus-lora.js`) — finds Python (or `--python` / `NAUTILUS_PYTHON`), launches `lora-studio/app.py`.
- `package.json` files includes `lora-studio/`; version bumped 0.11.0-rc.13 → **0.12.0**.
- HTTP `/lora` → `NAUTILUS_LORA_URL` or http://127.0.0.1:7860/ (302).
- Web panel header link: `LoRA Studio ↗` (target `/lora`).
- Original training script and eval semantics unchanged. Data guard: `train.jsonl` + `train.sha256`;
  holdout/eval names refused; extraArgs cannot override `--model`/`--train`/`--out`.

## Checks (2026-12-21)

| Check | Result |
|---|---|
| `node --test test` | **96/96 pass** (93 existing + 3 new LoRA Studio tests) |
| `node --test test/lora-studio.test.js` | 3/3 pass (CLI, `/lora` route, real UI server APIs) |
| Python | `py_compile` OK; UI server / HTTP endpoints exercised |
| Browser | Edge: zh / en screenshots; accessibility tree verified; “模型体检” modal invoked successfully |
| GPU run | 1-step QLoRA run launched through UI `/api/start`; queue A→B auto-start verified; strict eval `limit=1` via `/api/eval/start` verified |
| Release | npm tarball + GitHub tree zip/tar.gz + SHA256SUMS generated; see `github-release/` |

> 9B fine-tuning **effect remains unproven/negative** from earlier strict eval: base 54/60 vs 1024 adapter 51/60
> vs train_big adapter 48/60. This UI does not change that result and must not be cited as evidence of effect.

## Known limitations

- UI has no chat playground / DPO / full fine-tuning / multimodal; no mid-run checkpoint or resume.
- Queue is in-memory and single-GPU; restart loses queue.
- Eval requires frozen holdout guard files (sha + manifest + mtime/size guard); arbitrary JSONL is refused.
- 日本語 / Español: main UI localized; long-tail dynamic messages fall back to English.
- npm does not install Python deps; you need torch stack.

MIT · see [LICENSE](LICENSE) and [docs/LORA-STUDIO.md](docs/LORA-STUDIO.md).
