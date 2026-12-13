#!/usr/bin/env bash
# 可复现小规模实验：export -> distill -> train -> eval
set -euo pipefail
EXPORT="${1:?usage: run-experiment.sh <export-dir> [model]}"
MODEL="${2:-HuggingFaceTB/SmolLM2-135M-Instruct}"
OUT="${3:-./distill-out}"
PY="${PYTHON:-python3}"

node bin/nautilus-distill.js --export "$EXPORT" --out "$OUT/data" --holdout 0.1
"$PY" distill/train_qlora.py --model "$MODEL" --train "$OUT/data/train.jsonl" \
  --out "$OUT/adapter" --max-steps 60 --max-len 64 --lr 2e-3 --r 16 \
  --batch 4 --grad-accum 1 --no-4bit
"$PY" distill/eval_qa.py --model "$MODEL" --adapter "$OUT/adapter" \
  --eval "$OUT/data/eval.jsonl" --out "$OUT/eval.json" --max-new 24
