# Nautilus LoRA Studio (v0.12.0)

**Local, offline-friendly, high-freedom LoRA / QLoRA fine-tuning workbench**, shipped with nautilus-mcp.
The UI is a local-only web page (`127.0.0.1:7860`, Python stdlib HTTP server, no CDN, no third-party frontend deps);
training still goes through `distill/train_qlora.py`, data still guarded by `train.jsonl + train.sha256`,
evaluation still uses the strict holdout script.

> In one line: turn "choose model → inspect data → set params → preflight → train → live log/report → strict eval → compare runs"
> into a local workbench with a zh/en/ja/es interface, 20+ new features and 20+ new buttons.

![LoRA Studio](../lora-studio/screenshot-en.png)

## Start

```bash
# From npm / GitHub package (Node 20+; bring your own Python 3 + torch/transformers/peft/datasets/bitsandbytes)
nautilus-lora --open
# nautilus-lora --port 7860 --host 127.0.0.1 --python /path/to/python
# Or directly from the repo:
python lora-studio/app.py --port 7860 --open
```

- Default URL: **http://127.0.0.1:7860/**
- Windows: double-click `lora-studio/start_lora_ui.cmd` (desktop shortcut "LoRA微调界面").
- `nautilus-http` web panel now has a **`/lora` 302 redirect** and a header "LoRA Studio ↗" link (`NAUTILUS_LORA_URL` overrides target).
- Python deps are **not installed by npm**; the environment badges (top-right area / env panel) show whether torch, transformers,
  peft, datasets, bitsandbytes, train script and eval script are available.

## Features (26 new vs the first v0.11 LoRA Studio UI)

| # | Feature | Notes / entry |
|---:|---|---|
| 1 | **4-language UI** | Simplified Chinese / English / Japanese / Spanish; top-right selector, `?lang=en` shareable, persisted in localStorage. Main labels, buttons, states, dialogs translated |
| 2 | **Local model discovery** | Scans `models/`, HF cache, LM Studio, **Ollama `/api/tags`**, `NAUTILUS_MODEL_DIRS`; marks HF trainable vs Ollama inference-only (found Qwen3.5-9B + 2 Ollama models here) |
| 3 | **Model inspector** | `Inspect model`: model_type, architectures, context, vocab, hidden size, layers, dtype, tokenizer, key files, quantization/auto_map/context warnings; supports Qwen3.5 `text_config` nesting |
| 4 | **Dataset health** | `Inspect data`: sha vs `train.sha256`, invalid JSON, missing user/assistant, `####` finals, duplicate prompts, **holdout prompt overlap**, char length / avg token estimate |
| 5 | **Dataset builder** | `New dataset`: one JSON line per row (messages or user/assistant) or `user ||| assistant`; optional strict `####` suffix, overwrite; writes `train.jsonl` + `train.sha256` ready to train |
| 6 | **Built-in presets** | Fast smoke (default) / 16GB safe / light economy / long context 2048 / quick 32 steps; `Apply preset` fills the form |
| 7 | **Custom presets** | `Save as preset` / `Delete preset` stored in `lora-studio/presets.json` (built-ins cannot be deleted) |
| 8 | **Extra CLI args** | Free pass-through (e.g. `--no-4bit --flash-attn`) but cannot override `--model` / `--train` / `--out` (keeps the data guard intact) |
| 9 | **Preflight (dry-run)** | `Preflight` → `/api/validate`: checks model/data/sha/args without touching GPU, estimates optimizer steps, warns about context/OOM |
| 10 | **Command preview & copy** | Live command preview as the form changes; `Copy command` |
| 11 | **Copy config JSON** | `Copy config` copies model/data/params/label/extra args as JSON |
| 12 | **Recipe export / import** | `Export recipe` downloads JSON; `Import recipe` restores the whole form (model, data, params) |
| 13 | **Run labels** | `Run label` (≤80 chars) stored in meta and shown in recent runs for comparison |
| 14 | **Training queue** | `Add to queue` while a run is active; next queued run auto-starts after the current run finishes/fails; `Clear queue`; shows queue & waiting count |
| 15 | **Load historical config** | Per-run `Load config` restores the entire form (params/data/model) |
| 16 | **Compare runs** | Tick 2 runs → `Compare selected`: config differences, report metric deltas, strict eval side-by-side |
| 17 | **Delete run** | Per-run `Delete` (confirm; active/evaluating runs protected): removes adapter, log, report |
| 18 | **Download log** | `Download log` fetches the full `train.log` (not only the 180-line UI tail) |
| 19 | **Download report.json** | `Download report.json` inside the report card |
| 20 | **Open output folder** | Opens `runs/<id>/` in the OS file manager (Windows/macOS/Linux) |
| 21 | **Strict final-answer eval integration** | `Run eval` on an adapter: calls bundled `eval_strict.py`; default holdout path, editable path/`max_new`/`limit`; shows strictHit, hashHit, pct, seconds, error log; `Stop eval` |
| 22 | **Copy eval command** | `Copy eval command` gives the equivalent eval_strict command for terminal reproduction |
| 23 | **OOM-safe downgrade** | `OOM-safe preset` sets max_len=512 / grad_accum=32 / batch=1 to reduce VRAM peak |
| 24 | **GPU / disk / env panel** | GPU util/MB/temp/name; disk free, runs size; badges for Python, torch/transformers/peft/datasets/bitsandbytes/train/eval; `Refresh` rescans |
| 25 | **Keyboard shortcuts** | `Ctrl+Enter` = start fine-tune; `Esc` = close dialog; Enter in inputs does not reload the page |
| 26 | **Progress-parse fix** | Only accepts the Trainer `s/it` tqdm line and **explicitly excludes `Loading weights:`** → 153/427 weight loading is not misread as step 153/427 |

Plus platform integration: `nautilus-lora` CLI, `nautilus-http` `/lora` redirect, web-panel entry; `app.py` has `--version` and `--port 0` for tests.

### New buttons (≥10; actually 23 persistent + 3 builder + 2 per-row + modal close)

- Model: `Refresh library`, `Inspect model`
- Data: `Inspect data`, `New dataset`
- Presets: `Apply preset`, `Save as preset`, `Delete preset`, `OOM-safe preset`
- Command: `Copy command`, `Copy config`, `Preflight`, `Export recipe`, `Import recipe`
- Main action: `Add to queue`
- Monitor: `Refresh`, `Download log`, `Open output folder`, `Download report.json`
- Eval: `Run eval`, `Stop eval`, `Copy eval command`
- Runs: `Compare selected`, `Clear queue`; per-row `Load config` / `Delete` / `Log`
- Builder dialog: `Save & select` / `Insert example` / `Cancel`

## Languages

- Top-right selector: Simplified Chinese (default), English, 日本語, Español; also `http://127.0.0.1:7860/?lang=en`.
- Auto-selects from `navigator.language` first; choice persisted in localStorage.
- zh / en have full main-UI translations; ja / es cover navigation, section titles, buttons, states, queue, eval and main dialogs; long-tail dynamic messages fall back to English.
- Backend validation errors include both Chinese and English (e.g. `训练数据不存在 / training data not found`).

## Training & data guard

- UI only calls `distill/train_qlora.py` (v0.11.0-rc.13, includes `EmptyCudaCacheCallback`); does not alter training code or read eval data.
- `/api/validate` & `/api/start` recompute `train.sha256`; mismatch, non-`train.jsonl` names, non-local HF dirs are refused.
- 1 epoch automatically uses `--smoke` (writes report.json); >1 uses `--epochs` (warmup 5).
- `Extra CLI args` cannot contain `--model` / `--train` / `--out`.
- Output: `lora-studio/runs/run-YYYYMMDD-HHMMSS/` — adapter, `report.json`, `train.log`, `meta.json` (+ `strict_eval.json` after eval).
- Dataset health checks holdout overlap (read-only) against adjacent `review_lead_9b_data/eval/holdout.jsonl` candidates.

## Honest limitations

- It is a **LoRA fine-tuning UI**, not a chat/inference UI; no chat playground, multimodal training, full fine-tune or DPO UI.
- Training is still 4-bit QLoRA via `train_qlora.py`; no mid-run checkpoint / resume (stopping loses that run); no auto OOM retry (only OOM-safe preset button).
- Queue is **in memory**; server restart loses it. Single training run at a time; training and eval mutually refuse to overlap.
- Bundled `eval_strict.py` requires frozen holdout guard files (`holdout.sha256`, `manifest.json`, `holdout.guard.json`) next to the eval set; arbitrary JSONL is refused (by design). A clean install without these gets a failed-eval log, never a fake result.
- Does not auto-download models or install Python deps.
- Japanese / Spanish are main-UI translations, not exhaustive legal-grade localization.
- **9B fine-tuning effect is still not proven positive**: under strict scoring, base 54/60, 1024 adapter 51/60, train_big adapter 48/60. The UI does not change this and must not be cited as “effect achieved”.

## Files

```
lora-studio/
  app.py            stdlib HTTP server + training/queue/eval/data/model/presets APIs
  index.html        single-file UI (inline CSS/JS/I18N, no CDN)
  eval_strict.py    strict final-answer eval (copied from review_lead_9b_data)
  start_lora_ui.cmd Windows launcher
  datasets/demo-32/ 32-row demo dataset (self-test / sanity)
  presets.json      custom presets (created on demand)
  runs/             per-run outputs (runtime; GitHub release has no old runs)
bin/nautilus-lora.js CLI (find Python → launch app.py)
test/lora-studio.test.js CLI/HTTP/API tests
```

## Self-check

```bash
cd nautilus-mcp-0.11
node --test test                       # 96/96
node --test test/lora-studio.test.js   # 3/3
python lora-studio/app.py --version    # 0.12.0
python -m py_compile lora-studio/app.py lora-studio/eval_strict.py
npm pack --dry-run
```

Actual checks (2026-12-21):

- Full `node --test test`: **96/96 pass** (93 existing + 3 LoRA Studio); source, GitHub staging tree, and clean npm extraction each verified.
- LoRA Studio UI tests: real app.py on random port, bootstrap/state, model inspect, data health, dataset builder (JSONL + `user|||assistant`), `train.sha256` verification, preflight/protected args, preset save/delete, error guards.
- Real browser: Edge opened http://127.0.0.1:7860/, zh & English screenshots, model-inspect modal invoked; accessibility tree confirms buttons, recent runs, help card and state.
- Real GPU: 1-step QLoRA run via UI `/api/start` succeeded; queue A→B auto-start succeeded; strict eval `limit=1` via `/api/eval/start` succeeded (51 s, strictHit 0/1; path check only).
- All changes are in `nautilus-mcp-0.11`; version `0.12.0`; release artifacts in `github-release/`.

## Related

- 9B negative result: `docs/NEGATIVE-RESULT-9B-20261216.md`
- Training script: `distill/train_qlora.py`
- CLI training guide: `distill/QLORA-9B.md`
- 中文版：`docs/LORA-STUDIO.md`
