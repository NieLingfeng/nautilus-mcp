# Publishing v0.12.0 to GitHub

This release directory contains a clean source tree **without** internal review dumps, run outputs, adapters,
node_modules, or personal paths from the 9B experiments. The verification evidence (tests, screenshots,
negative-result report) is included in text form.

## Assets (in `../github-release/`)

| File | Purpose |
|---|---|
| `nautilus-mcp-0.12.0.tgz` | npm tarball (`npm install -g ./nautilus-mcp-0.12.0.tgz`) |
| `nautilus-mcp-v0.12.0-source.zip` | GitHub source zip (same clean tree) |
| `nautilus-mcp-v0.12.0-source.tar.gz` | same tree as tar.gz |
| `SHA256SUMS.txt` | checksums of the three artifacts |
| `nautilus-mcp-v0.12.0/` | unpacked clean source tree (ready for `git init` / upload) |

`lora-studio/screenshot.png` / `screenshot-en.png` are included in the source tree and referenced by docs.

## 1. Create the repo

```bash
cd nautilus-mcp-v0.12.0
git init
git add .
git commit -m "release: v0.12.0 — Nautilus LoRA Studio"
git branch -M main
git remote add origin https://github.com/<you>/nautilus-mcp.git
git push -u origin main
git tag -a v0.12.0 -m "v0.12.0 — LoRA Studio"
git push origin v0.12.0
```

Or simply upload the tree in GitHub web UI (Add file → Upload files / import repository) and create
release tag `v0.12.0`.

## 2. Create the GitHub Release

```bash
gh release create v0.12.0 \
  ../nautilus-mcp-0.12.0.tgz \
  ../nautilus-mcp-v0.12.0-source.zip \
  ../nautilus-mcp-v0.12.0-source.tar.gz \
  ../SHA256SUMS.txt \
  --title "v0.12.0 — Nautilus LoRA Studio" \
  --notes-file RELEASE_NOTES-v0.12.0.md
```

Or in the web UI: Releases → Draft a new release → tag `v0.12.0` → title "Nautilus MCP v0.12.0 — LoRA Studio"
→ paste `RELEASE_NOTES-v0.12.0.md` → attach the three assets + SHA256SUMS.

## 3. After publishing (npm, optional)

```bash
npm publish ./nautilus-mcp-0.12.0.tgz
# then users:
npm install -g nautilus-mcp
nautilus-lora --open
```

The package has **no npm dependencies**; Python + torch stack is a user prerequisite for training/eval.
The UI server itself only uses Python stdlib.

## 4. What to verify after unpacking

```bash
node --test test                     # 96/96
node bin/nautilus-lora.js --help
python3 -m py_compile lora-studio/app.py lora-studio/eval_strict.py
node bin/nautilus-lora.js --open     # http://127.0.0.1:7860/
```

If you don't have the 9B local model, the UI still opens; use "模型目录" to point at any local HuggingFace model dir
(not Ollama GGUF). The demo dataset `lora-studio/datasets/demo-32` is included for a small sanity attempt.
Read `docs/LORA-STUDIO.md` before claiming training “effect”: earlier strict evals were negative.
