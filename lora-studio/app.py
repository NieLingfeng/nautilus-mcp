#!/usr/bin/env python3
"""Nautilus LoRA Studio v2 — a local, high-freedom UI around nautilus-mcp's train_qlora.py.

Only the Python standard library is required by this server.
Run:  python lora-studio/app.py --port 7860 --open

New in v0.12.0:
  * model library discovery (local dirs + HF cache + Ollama), model inspector
  * dataset inspector + dataset builder (JSONL / "user ||| assistant")
  * built-in/custom parameter presets, recipe import/export, extra CLI args
  * dry-run preflight, run queue, run labels, load/compare/delete runs
  * strict-eval integration, log/report artifacts, open output folder
  * i18n-friendly JSON errors (UI: zh-CN / en / ja / es), disk + env checks
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import os
import re
import shlex
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

APP_VERSION = "0.12.0"

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
WORKSPACE = REPO.parent
TRAIN_SCRIPT = REPO / "distill" / "train_qlora.py"
EVAL_SCRIPT = HERE / "eval_strict.py"
RUNS_DIR = HERE / "runs"
DATASETS_DIR = HERE / "datasets"
PRESETS_FILE = HERE / "presets.json"
STATIC_INDEX = HERE / "index.html"
MODEL_DIR = WORKSPACE / "models"
DEFAULT_MODEL_DIR = MODEL_DIR / "Qwen3.5-9B"

DEFAULT_PORT = 7860
SUFFIX = "\n请逐步推理，并在最后一行只写 `#### <最终数字>`。"
DEFAULT_EVAL_CANDIDATES = [
    REPO / "review_lead_9b_data" / "eval" / "holdout.jsonl",
    HERE / "eval" / "holdout.jsonl",
]

DEFAULTS = {
    "epochs": 1,
    "maxLen": 1024,
    "batch": 1,
    "gradAccum": 16,
    "lr": 0.0001,
    "r": 16,
    "alpha": 32,
    "seed": 42,
    "maxSteps": 0,
}

BUILTIN_PRESETS = [
    {"id": "fast", "builtin": True, "params": dict(DEFAULTS)},
    {"id": "safe", "builtin": True, "params": {**DEFAULTS, "maxLen": 768, "lr": 0.00005, "gradAccum": 16}},
    {"id": "light", "builtin": True, "params": {**DEFAULTS, "maxLen": 512, "gradAccum": 32, "lr": 0.00005, "r": 8, "alpha": 16}},
    {"id": "long", "builtin": True, "params": {**DEFAULTS, "maxLen": 2048, "lr": 0.00005}},
    {"id": "quick32", "builtin": True, "params": {**DEFAULTS, "maxSteps": 32}},
]

SUFFIX_RE = re.compile(r"\x1b\[[0-9;]*[A-Za-z]")
# Only the Trainer's optimizer-step tqdm line uses "s/it"; the model loader also does
# ("Loading weights: 153/427 [00:09<00:12, 22.85s/it]") and is excluded explicitly below.
STEP_RE = re.compile(r"(\d+)\s*/\s*(\d+)\s*\[[^\]\n]*s/it\]")
RUN_RE = re.compile(r"^run-\d{8}-\d{6}(?:-\d+)?$")

LOCK = threading.RLock()

STATE = {
    "status": "idle",
    "runId": None,
    "outDir": None,
    "logPath": None,
    "startedAt": None,
    "finishedAt": None,
    "elapsed": 0,
    "step": 0,
    "totalSteps": 0,
    "percent": 0,
    "args": None,
    "label": "",
    "command": None,
    "error": None,
    "report": None,
    "logTail": [],
    "gpu": None,
    "gpuAt": 0.0,
    "_startedAtTs": None,
}

EVAL_STATE = {
    "status": "idle",
    "runId": None,
    "evalPath": None,
    "maxNew": 512,
    "limit": 0,
    "done": 0,
    "total": 0,
    "strictHit": 0,
    "hashHit": 0,
    "strictAccuracy": None,
    "seconds": None,
    "error": None,
    "logTail": [],
    "outPath": None,
    "startedAt": None,
    "finishedAt": None,
}

ACTIVE_PROC = None
READER = None
STOP_REQUESTED = False
EVAL_PROC = None
EVAL_READER = None
EVAL_STOP = False
QUEUE: list[dict] = []
QUEUE_SEQ = 0

MODEL_CACHE = {"at": 0.0, "models": []}
DATASET_CACHE = None
DISK_CACHE = {"at": 0.0, "value": None}
GPU_CACHE = {"at": 0.0, "value": None}


# --------------------------------------------------------------------------- utils


def now_iso():
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def _norm_msg(text):
    return " ".join(str(text or "").strip().lower().split())


def _row_user(row):
    msgs = row.get("messages") if isinstance(row, dict) else None
    if not isinstance(msgs, list):
        return ""
    for m in msgs:
        if isinstance(m, dict) and m.get("role") == "user":
            return str(m.get("content") or "")
    return ""


def _row_assistant(row):
    msgs = row.get("messages") if isinstance(row, dict) else None
    if not isinstance(msgs, list):
        return ""
    out = []
    for m in msgs:
        if isinstance(m, dict) and m.get("role") == "assistant":
            out.append(str(m.get("content") or ""))
    return "\n".join(out)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def count_rows(path: Path) -> int:
    n = 0
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if line.strip():
                n += 1
    return n


def _dir_bytes(path: Path) -> int:
    total = 0
    try:
        for root, _dirs, files in os.walk(path):
            for name in files:
                try:
                    total += (Path(root) / name).stat().st_size
                except OSError:
                    pass
    except OSError:
        pass
    return total


def _gb(n: int | float) -> float:
    return round(float(n) / (1024 ** 3), 2)


# --------------------------------------------------------------------------- datasets


def candidate_datasets() -> list[Path]:
    found: list[Path] = []
    env = os.environ.get("NAUTILUS_LORA_DATASETS", "")
    for part in env.split(os.pathsep):
        if part.strip():
            p = Path(part.strip())
            if p.is_file() and p.name.lower() == "train.jsonl":
                found.append(p)
    base = REPO / "review_lead_9b_data"
    if base.is_dir():
        found += list(base.glob("*/train.jsonl"))
    v4 = REPO / "v4-distill-review" / "data" / "train.jsonl"
    if v4.is_file():
        found.append(v4)
    if DATASETS_DIR.is_dir():
        found += list(DATASETS_DIR.glob("*/train.jsonl"))
    out, seen = [], set()
    def order(p: Path):
        s = str(p).replace("\\", "/")
        if "train_big" in s: return (0, s)
        if "train_1024/train.jsonl" in s: return (1, s)
        if "datasets/" in s: return (2, s)
        return (3, s)
    for p in sorted(found, key=order):
        try:
            rp = str(p.resolve()).lower()
        except OSError:
            rp = str(p).lower()
        if rp not in seen:
            seen.add(rp)
            out.append(p)
    return out


def dataset_checks(path: Path) -> dict:
    try:
        path = Path(path).expanduser().resolve()
    except OSError:
        path = Path(path)
    info = {
        "path": str(path), "name": path.parent.name, "exists": path.is_file(),
        "rows": None, "bytes": None, "sha256": None, "expected": None,
        "shaState": "missing", "error": None, "source": "local",
    }
    if not path.is_file():
        info["error"] = "文件不存在 / file not found"
        return info
    try:
        if HERE / "datasets" in path.parents:
            info["source"] = "studio"
        info["bytes"] = path.stat().st_size
        info["rows"] = count_rows(path)
        shafile = path.parent / "train.sha256"
        if shafile.is_file():
            try:
                info["expected"] = shafile.read_text(encoding="utf-8").strip().split()[0].lower()
            except Exception:
                info["expected"] = None
        info["sha256"] = sha256_file(path)
        if info["expected"]:
            info["shaState"] = "match" if info["sha256"] == info["expected"] else "mismatch"
    except Exception as exc:  # noqa: BLE001
        info["error"] = str(exc)
    return info


def list_datasets(force=False):
    global DATASET_CACHE
    if DATASET_CACHE is not None and not force:
        return DATASET_CACHE
    DATASET_CACHE = [dataset_checks(p) for p in candidate_datasets()]
    return DATASET_CACHE


def sample_from_dataset(path: Path, n: int = 2) -> list[dict]:
    out = []
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except Exception:
                    continue
                out.append({"user": _row_user(row)[:700], "assistant": _row_assistant(row)[:700]})
                if len(out) >= n:
                    break
    except Exception as exc:  # noqa: BLE001
        return [{"error": str(exc)}]
    return out


def _find_holdout_for(path: Path) -> Path | None:
    cands = [path.parent.parent / "eval" / "holdout.jsonl",
             path.parent / "holdout.jsonl",
             path.parent / "eval" / "holdout.jsonl",
             REPO / "review_lead_9b_data" / "eval" / "holdout.jsonl"]
    for c in cands:
        try:
            if c.is_file():
                return c.resolve()
        except OSError:
            pass
    return None


def dataset_health(path: Path) -> dict:
    """Full dataset health report: parsing, masks, duplicates, leakage, length."""
    info = dataset_checks(path)
    rep = {
        "ok": False, "path": info["path"], "rows": info.get("rows") or 0,
        "shaState": info.get("shaState"), "sha256": info.get("sha256"),
        "invalidJson": 0, "missingUser": 0, "missingAssistant": 0,
        "emptyContent": 0, "withFinal": 0, "duplicatePrompts": 0,
        "avgUserChars": 0, "avgAssistantChars": 0, "maxTotalChars": 0,
        "estAvgTokens": 0, "holdout": None, "warnings": [], "error": None,
    }
    if info.get("error") or not info.get("exists"):
        rep["error"] = info.get("error") or "file not found"
        return rep
    p = Path(info["path"])
    prompts, total_chars, user_chars, asst_chars = [], [], [], []
    finals = 0
    try:
        with open(p, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                if not line.strip():
                    continue
                try:
                    row = json.loads(line)
                except Exception:
                    rep["invalidJson"] += 1
                    continue
                if not isinstance(row, dict):
                    rep["invalidJson"] += 1
                    continue
                msgs = row.get("messages")
                if not isinstance(msgs, list):
                    rep["missingUser"] += 1
                    rep["missingAssistant"] += 1
                    continue
                u = _row_user(row)
                a = _row_assistant(row)
                if not u.strip():
                    rep["missingUser"] += 1
                if not a.strip():
                    rep["missingAssistant"] += 1
                if not u.strip() or not a.strip():
                    continue
                if not u.strip().strip():
                    rep["emptyContent"] += 1
                if "\x00" in u or "\x00" in a:
                    rep["emptyContent"] += 1
                prompts.append(_norm_msg(u))
                user_chars.append(len(u)); asst_chars.append(len(a)); total_chars.append(len(u) + len(a))
                if "####" in a:
                    finals += 1
    except Exception as exc:  # noqa: BLE001
        rep["error"] = str(exc)
        return rep

    rep["withFinal"] = finals
    rep["duplicatePrompts"] = max(0, len(prompts) - len(set(prompts)))
    if user_chars:
        rep["avgUserChars"] = round(sum(user_chars) / len(user_chars))
        rep["avgAssistantChars"] = round(sum(asst_chars) / len(asst_chars))
        rep["maxTotalChars"] = max(total_chars)
        # rough token estimate: ~3.2 chars/token for mixed CJK/Latin; not fed to the trainer.
        rep["estAvgTokens"] = int(round(sum(total_chars) / len(total_chars) / 3.2))
    hold = _find_holdout_for(p)
    if hold is not None:
        try:
            hp = set()
            with open(hold, "r", encoding="utf-8", errors="replace") as f:
                for line in f:
                    if line.strip():
                        try:
                            hp.add(_norm_msg(_row_user(json.loads(line))))
                        except Exception:
                            pass
            hp.discard("")
            overlap = sum(1 for x in prompts if x and x in hp)
            rep["holdout"] = {"path": str(hold), "rows": len(hp), "overlap": overlap,
                              "sha256": sha256_file(hold) if hold.stat().st_size < 64 * 1024 * 1024 else None}
            if overlap:
                rep["warnings"].append(f"holdout overlap: {overlap} rows / 题面与 holdout 重复 {overlap}")
        except Exception as exc:  # noqa: BLE001
            rep["holdout"] = {"path": str(hold), "error": str(exc)}
    if rep["shaState"] != "match":
        rep["warnings"].append("train.sha256 missing or mismatch / 缺少或 sha 不匹配")
    if rep["invalidJson"]:
        rep["warnings"].append(f"invalid JSON lines: {rep['invalidJson']} / 非法 JSON 行")
    if rep["missingUser"] or rep["missingAssistant"]:
        rep["warnings"].append("missing user/assistant messages / 缺少 user/assistant 消息")
    if rep["duplicatePrompts"]:
        rep["warnings"].append(f"duplicate prompts: {rep['duplicatePrompts']} / 重复题面")
    if finals < rep["rows"]:
        rep["warnings"].append(f"without #### final: {rep['rows'] - finals} / 缺少 #### 终答")
    rep["ok"] = (rep["invalidJson"] == 0 and rep["missingUser"] == 0 and rep["missingAssistant"] == 0
                 and rep["duplicatePrompts"] == 0 and not (rep["holdout"] or {}).get("overlap", 0)
                 and rep["shaState"] == "match")
    return rep


def _slug_dataset(name: str) -> str:
    s = re.sub(r"[^0-9A-Za-z_\-\u4e00-\u9fff]+", "-", (name or "").strip()).strip("-")
    s = s[:60].strip("-")
    return s or ("dataset-" + time.strftime("%Y%m%d-%H%M%S"))


def create_dataset(body: dict) -> dict:
    name = str(body.get("name") or "").strip()
    text = str(body.get("text") or "")
    append_suffix = bool(body.get("appendSuffix"))
    overwrite = bool(body.get("overwrite"))
    if not text.strip():
        raise ValueError("dataset text is empty / 数据集内容为空")
    slug = _slug_dataset(name)
    out_dir = DATASETS_DIR / slug
    if out_dir.exists() and not overwrite:
        raise ValueError("dataset name already exists (check overwrite) / 同名数据集已存在（勾选覆盖）")
    rows = []
    errors = []
    for i, line in enumerate(text.splitlines(), 1):
        if not line.strip():
            continue
        obj = None
        try:
            obj = json.loads(line)
        except Exception:
            if "|||" in line:
                a, b = line.split("|||", 1)
                if a.strip() and b.strip():
                    obj = {"messages": [{"role": "user", "content": a.strip()},
                                        {"role": "assistant", "content": b.strip()}]}
        msgs = None
        if isinstance(obj, dict):
            if isinstance(obj.get("messages"), list):
                msgs = []
                for m in obj["messages"]:
                    if not isinstance(m, dict) or m.get("role") not in ("system", "user", "assistant"):
                        msgs = None; break
                    if not str(m.get("content", "")).strip():
                        msgs = None; break
                    msgs.append({"role": m["role"], "content": str(m["content"])})
            elif obj.get("user") is not None and obj.get("assistant") is not None:
                msgs = [{"role": "user", "content": str(obj.get("user") or "")},
                        {"role": "assistant", "content": str(obj.get("assistant") or "")}]
                if obj.get("system"):
                    msgs.insert(0, {"role": "system", "content": str(obj["system"])})
        if not msgs or not any(m["role"] == "user" for m in msgs) or not any(m["role"] == "assistant" for m in msgs):
            errors.append(f"line {i}: need JSON with messages, or user|||assistant")
            continue
        if append_suffix:
            for m in msgs:
                if m["role"] == "user" and "####" not in m["content"]:
                    m["content"] = m["content"].rstrip() + SUFFIX
        rows.append({"messages": msgs, "meta": {"source": "lora-studio-builder", "line": i}})
    if errors:
        raise ValueError("；".join(errors[:5]) + (f"（共 {len(errors)} 行错误）" if len(errors) > 5 else ""))
    if not rows:
        raise ValueError("no valid rows found / 没有有效数据行")
    if len(rows) > 20000:
        raise ValueError("too many rows (max 20000) / 行数过多")
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "train.jsonl"
    with open(out_file, "w", encoding="utf-8", newline="\n") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    h = sha256_file(out_file)
    (out_dir / "train.sha256").write_text(f"{h}  train.jsonl\n", encoding="utf-8")
    (out_dir / "dataset.meta.json").write_text(json.dumps({
        "name": name or slug, "createdAt": now_iso(), "rows": len(rows),
        "sha256": h, "appendSuffix": append_suffix, "by": "lora-studio"
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    global DATASET_CACHE
    DATASET_CACHE = None
    return {"ok": True, "path": str(out_file.resolve()), "rows": len(rows), "sha256": h, "name": slug}


# --------------------------------------------------------------------------- model library


def _ollama_models() -> list[dict]:
    out = []
    try:
        req = urllib.request.Request("http://127.0.0.1:11434/api/tags", headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=1.5) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
        for m in data.get("models", []):
            name = m.get("name") or m.get("model")
            if not name:
                continue
            details = m.get("details") or {}
            out.append({
                "path": f"ollama:{name}", "name": name, "source": "ollama", "kind": "ollama",
                "availableForTraining": False, "sizeGB": _gb(m.get("size") or 0) if m.get("size") else None,
                "detail": f"{details.get('family', '')} {details.get('parameter_size', '')} · {details.get('quantization_level', '')}".strip(" ·"),
            })
    except Exception:  # noqa: BLE001 - Ollama is optional
        return []
    return out


def _hf_cache_dirs():
    homes = []
    for env in ("HF_HUB_CACHE",):
        if os.environ.get(env):
            homes.append(Path(os.environ[env]))
    if os.environ.get("HF_HOME"):
        homes.append(Path(os.environ["HF_HOME"]) / "hub")
    homes += [Path.home() / ".cache" / "huggingface" / "hub"]
    for h in homes:
        try:
            if h.is_dir():
                yield h
        except OSError:
            pass


def _add_model(out, seen, path, name, source, kind="hf", size=None, detail="", available=None):
    key = str(path).lower()
    if key in seen:
        return
    seen.add(key)
    p = Path(path)
    if available is None:
        available = p.is_dir() and (p / "config.json").is_file()
    out.append({"path": str(path), "name": name, "source": source, "kind": kind,
                "availableForTraining": bool(available), "sizeGB": size, "detail": detail})


def scan_models(force=False) -> list[dict]:
    if not force and MODEL_CACHE["models"] and time.time() - MODEL_CACHE["at"] < 20:
        return MODEL_CACHE["models"]
    out, seen = [], set()
    roots = []
    env = os.environ.get("NAUTILUS_MODEL_DIRS", "")
    for part in env.split(os.pathsep):
        if part.strip():
            roots.append((Path(part.strip()), "env"))
    roots += [(MODEL_DIR, "local"), (REPO / "models", "local"),
              (Path.home() / ".cache" / "lm-studio" / "models", "lm-studio"),
              (Path.home() / "models", "local")]
    for root, source in roots:
        try:
            if not root.is_dir():
                continue
            for d in sorted(root.iterdir()):
                if d.is_dir() and (d / "config.json").is_file():
                    _add_model(out, seen, d, d.name, source, "hf", _gb(_dir_bytes(d)))
        except OSError:
            pass
    # LM Studio nests models two levels deeper; cheap bounded scan
    try:
        lm = Path.home() / ".cache" / "lm-studio" / "models"
        if lm.is_dir():
            for cfg in lm.glob("*/*/config.json"):
                _add_model(out, seen, cfg.parent, cfg.parent.name, "lm-studio", "hf", _gb(_dir_bytes(cfg.parent)))
    except OSError:
        pass
    for hub in _hf_cache_dirs():
        try:
            for d in sorted(hub.glob("models--*")):
                snaps = d / "snapshots"
                if not snaps.is_dir():
                    continue
                cand = [s for s in snaps.iterdir() if (s / "config.json").is_file()]
                if not cand:
                    continue
                cand.sort(key=lambda x: x.stat().st_mtime, reverse=True)
                model_name = d.name.replace("models--", "").replace("--", "/")
                _add_model(out, seen, cand[0], model_name, "hf-cache", "hf", _gb(_dir_bytes(cand[0])))
        except OSError:
            pass
    for m in _ollama_models():
        _add_model(out, seen, m["path"], m["name"], "ollama", "ollama", m.get("sizeGB"), m.get("detail", ""), False)
    # Default model first, trainable models before Ollama-only ones.
    def key(m):
        is_def = str(m["path"]).lower() == str(DEFAULT_MODEL_DIR).lower()
        return (0 if is_def else 1, 0 if m["availableForTraining"] else 1, (m["name"] or "").lower())
    out.sort(key=key)
    MODEL_CACHE.update({"at": time.time(), "models": out})
    return out


def inspect_model(path: str) -> dict:
    p = Path(path)
    if not p.is_dir():
        return {"ok": False, "error": "不是本地模型目录 / not a local model directory"}
    cfgp = p / "config.json"
    if not cfgp.is_file():
        return {"ok": False, "error": "缺少 config.json / missing config.json"}
    try:
        cfg = json.loads(cfgp.read_text(encoding="utf-8", errors="replace"))
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": f"config.json 解析失败 / invalid config.json: {exc}"}
    # Qwen3.5-9B (and many multimodal configs) keep language-model dimensions in
    # text_config; merge them for the health card while keeping top-level keys.
    text_cfg = cfg.get("text_config") if isinstance(cfg.get("text_config"), dict) else {}
    def cm(key):
        if key in cfg:
            return cfg.get(key)
        return text_cfg.get(key)
    files = {name: (p / name).is_file() for name in
             ("config.json", "tokenizer.json", "tokenizer_config.json", "tokenizer.model", "vocab.json",
              "model.safetensors.index.json", "pytorch_model.bin.index.json", "chat_template.jinja")}
    token_present = any(files[n] for n in ("tokenizer.json", "tokenizer_config.json", "tokenizer.model", "vocab.json"))
    warnings = []
    if not token_present:
        warnings.append("找不到 tokenizer 文件 / no tokenizer files found")
    if cfg.get("quantization_config"):
        warnings.append("config 含 quantization_config：4bit 加载时可能重复量化 / may double-quantize")
    if not cm("max_position_embeddings") and not cm("max_sequence_length"):
        warnings.append("config 未声明 max_position_embeddings / context length missing")
    if cfg.get("auto_map"):
        warnings.append("含 auto_map：可能启用 trust_remote_code / remote code may be required")
    return {
        "ok": True, "path": str(p), "name": p.name, "model_type": cfg.get("model_type"),
        "architectures": cfg.get("architectures") or [],
        "torch_dtype": cm("torch_dtype") or cm("dtype"),
        "vocab_size": cm("vocab_size"), "hidden_size": cm("hidden_size"),
        "layers": cm("num_hidden_layers"), "heads": cm("num_attention_heads"),
        "context": cm("max_position_embeddings") or cm("max_sequence_length"),
        "tie_word_embeddings": cfg.get("tie_word_embeddings"),
        "sizeGB": _gb(_dir_bytes(p)), "files": files, "tokenizerPresent": token_present,
        "warnings": warnings,
    }


# --------------------------------------------------------------------------- presets


def _load_custom_presets() -> list[dict]:
    try:
        if PRESETS_FILE.exists():
            data = json.loads(PRESETS_FILE.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return [x for x in data if isinstance(x, dict) and x.get("id") and isinstance(x.get("params"), dict)]
    except Exception:
        pass
    return []


def _save_custom_presets(items: list[dict]) -> None:
    tmp = PRESETS_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, PRESETS_FILE)


def _clean_params(d: dict) -> dict:
    out = {}
    ints = {"epochs": (1, 20), "maxLen": (128, 8192), "batch": (1, 8), "gradAccum": (1, 128),
            "r": (1, 128), "alpha": (1, 256), "seed": (0, 2_000_000_000), "maxSteps": (0, 100_000)}
    for k, (lo, hi) in ints.items():
        out[k] = _as_int(d.get(k, DEFAULTS[k]), k, lo, hi)
    out["lr"] = _as_float(d.get("lr", DEFAULTS["lr"]), "lr", 1e-7, 1e-2)
    return out


def list_presets():
    custom = []
    for x in _load_custom_presets():
        try:
            p = _clean_params(x.get("params", {}))
        except Exception:
            continue
        custom.append({"id": x["id"], "name": x.get("name") or x["id"], "builtin": False, "params": p})
    return BUILTIN_PRESETS + custom


def save_preset(body: dict):
    name = str(body.get("name") or "").strip()
    if not name:
        raise ValueError("preset name is required / 请填写预设名称")
    if len(name) > 60:
        raise ValueError("preset name too long / 预设名称过长")
    params = _clean_params(body.get("params") or {})
    custom = _load_custom_presets()
    # keep only known fields; preserve id when re-saving same name
    new_id = "p-" + hashlib.sha1(name.encode("utf-8")).hexdigest()[:10]
    custom = [x for x in custom if x.get("name") != name]
    custom.append({"id": new_id, "name": name, "params": params, "createdAt": now_iso()})
    _save_custom_presets(custom)
    return {"ok": True, "id": new_id, "presets": list_presets()}


def delete_preset(body: dict):
    pid = str(body.get("id") or "")
    custom = _load_custom_presets()
    if not any(x.get("id") == pid for x in custom):
        raise ValueError("only custom presets can be deleted / 只能删除自定义预设")
    _save_custom_presets([x for x in custom if x.get("id") != pid])
    return {"ok": True, "presets": list_presets()}


# --------------------------------------------------------------------------- GPU / disk / env


def gpu_info():
    exe = shutil.which("nvidia-smi")
    if not exe:
        return None
    try:
        cp = subprocess.run(
            [exe, "--query-gpu=name,memory.used,memory.total,utilization.gpu,temperature.gpu",
             "--format=csv,noheader,nounits"],
            capture_output=True, text=True, timeout=4,
        )
        if cp.returncode != 0 or not cp.stdout.strip():
            return None
        parts = [x.strip() for x in cp.stdout.strip().splitlines()[0].split(",")]
        if len(parts) < 5:
            return None
        return {"name": parts[0], "usedMB": int(float(parts[1])), "totalMB": int(float(parts[2])),
                "util": int(float(parts[3])), "tempC": int(float(parts[4]))}
    except Exception:  # noqa: BLE001
        return None


def disk_info():
    if DISK_CACHE["value"] is not None and time.time() - DISK_CACHE["at"] < 8:
        return DISK_CACHE["value"]
    try:
        du = shutil.disk_usage(str(HERE))
        runs_bytes = 0
        runs_count = 0
        if RUNS_DIR.is_dir():
            for d in RUNS_DIR.iterdir():
                if d.is_dir():
                    runs_count += 1
                    runs_bytes += _dir_bytes(d)
        val = {"freeGB": round(du.free / 1024 ** 3, 1), "totalGB": round(du.total / 1024 ** 3, 1),
               "runsGB": _gb(runs_bytes), "runsCount": runs_count}
    except Exception:  # noqa: BLE001
        val = {"freeGB": None, "totalGB": None, "runsGB": None, "runsCount": 0}
    DISK_CACHE.update({"at": time.time(), "value": val})
    return val


def env_check():
    def has(name):
        try:
            return importlib.util.find_spec(name) is not None
        except Exception:
            return False
    return {
        "python": sys.version.split()[0], "executable": sys.executable,
        "torch": has("torch"), "transformers": has("transformers"),
        "peft": has("peft"), "datasets": has("datasets"), "bitsandbytes": has("bitsandbytes"),
        "trainScript": TRAIN_SCRIPT.is_file(), "evalScript": EVAL_SCRIPT.is_file(),
    }


def default_eval_path() -> str | None:
    for p in DEFAULT_EVAL_CANDIDATES:
        try:
            if p.is_file():
                return str(p.resolve())
        except OSError:
            pass
    return None


def default_model():
    if DEFAULT_MODEL_DIR.is_dir() and (DEFAULT_MODEL_DIR / "config.json").is_file():
        return str(DEFAULT_MODEL_DIR)
    for m in scan_models():
        if m["availableForTraining"]:
            return m["path"]
    return ""


def default_dataset():
    ds = list_datasets()
    for d in ds:
        p = d["path"].replace("\\", "/")
        if p.endswith("/train_1024/train.jsonl"):
            return d["path"]
    return ds[0]["path"] if ds else ""


# --------------------------------------------------------------------------- state helpers


def _run_dir(run_id: str) -> Path:
    if not run_id or not RUN_RE.match(run_id):
        raise ValueError("invalid run id / 运行 ID 无效")
    p = (RUNS_DIR / run_id).resolve()
    if RUNS_DIR.resolve() not in p.parents:
        raise ValueError("invalid run id / 运行 ID 无效")
    return p


def _summ_report(rep: dict) -> dict:
    return {
        "steps": rep.get("steps"), "trainLoss": rep.get("trainLoss"),
        "seconds": rep.get("seconds"),
        "peakAllocatedGB": rep.get("hardware", {}).get("peakAllocatedGB", rep.get("peakGB")),
        "trainRows": rep.get("trainRows"), "trainSha256": rep.get("trainSha256"),
        "smoke": rep.get("smoke"), "epochs": rep.get("epochs"), "config": rep.get("config"),
        "out": rep.get("out"), "holdoutReadByTrainer": rep.get("holdoutReadByTrainer"),
    }


def _read_eval_summary(run_dir: Path) -> dict | None:
    p = run_dir / "strict_eval.json"
    if not p.is_file():
        return None
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
        return {"total": d.get("total"), "strictHit": d.get("strictHit"),
                "strictAccuracy": d.get("strictAccuracy"), "hashHit": d.get("hashHit"),
                "maxNew": d.get("maxNew"), "limit": d.get("limit"), "seconds": d.get("seconds")}
    except Exception:
        return None


def recent_runs(limit: int = 20) -> list[dict]:
    out = []
    if not RUNS_DIR.is_dir():
        return out
    dirs = sorted([p for p in RUNS_DIR.iterdir() if p.is_dir()], key=lambda x: x.stat().st_mtime, reverse=True)[:limit]
    for d in dirs:
        meta_path = d / "meta.json"
        if not meta_path.exists():
            continue
        try:
            m = json.loads(meta_path.read_text(encoding="utf-8"))
            report = None
            if (d / "report.json").exists():
                try:
                    report = _summ_report(json.loads((d / "report.json").read_text(encoding="utf-8")))
                except Exception:
                    report = None
            args = m.get("args") or {}
            out.append({
                "runId": d.name, "status": m.get("status", "unknown"),
                "startedAt": m.get("startedAt"), "finishedAt": m.get("finishedAt"),
                "label": m.get("label") or "",
                "train": m.get("train") or args.get("train"),
                "trainName": Path(str(m.get("train") or args.get("train") or "")).parent.name,
                "epochs": m.get("epochs") or args.get("epochs"),
                "args": args, "report": report, "eval": _read_eval_summary(d),
                "logPath": str(d / "train.log"),
            })
        except Exception:
            continue
    return out


def _write_meta(run_id: str, extra: dict | None = None):
    meta_path = RUNS_DIR / run_id / "meta.json"
    try:
        data = {}
        if meta_path.exists():
            data = json.loads(meta_path.read_text(encoding="utf-8"))
        data.update(extra or {})
        data.setdefault("runId", run_id)
        meta_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = meta_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, meta_path)
    except Exception:  # noqa: BLE001
        traceback.print_exc()


def _push_log_line(line: str):
    clean = SUFFIX_RE.sub("", line).rstrip("\r\n")
    with LOCK:
        tails = STATE.setdefault("logTail", [])
        tails.append(clean)
        if len(tails) > 600:
            del tails[: len(tails) - 600]
        m = None if "Loading weights" in clean else STEP_RE.search(clean)
        if m:
            step, total = int(m.group(1)), int(m.group(2))
            STATE["step"] = step
            if total > 0:
                STATE["totalSteps"] = total
                STATE["percent"] = round(step * 100.0 / total, 2)


def _push_eval_line(line: str):
    clean = SUFFIX_RE.sub("", line).rstrip("\r\n")
    with LOCK:
        tails = EVAL_STATE.setdefault("logTail", [])
        tails.append(clean)
        if len(tails) > 400:
            del tails[: len(tails) - 400]
        try:
            obj = json.loads(clean.strip())
        except Exception:
            obj = None
        if isinstance(obj, dict):
            if "i" in obj:
                EVAL_STATE["done"] = max(EVAL_STATE.get("done", 0), int(obj.get("i", 0)) + 1)
                if obj.get("ok"):
                    EVAL_STATE["strictHit"] = EVAL_STATE.get("strictHit", 0) + 1
                if not EVAL_STATE.get("total"):
                    EVAL_STATE["total"] = EVAL_STATE.get("done", 0)
            elif "strictHit" in obj and "total" in obj:
                EVAL_STATE["total"] = int(obj.get("total") or 0)
                EVAL_STATE["strictHit"] = int(obj.get("strictHit") or 0)
                EVAL_STATE["hashHit"] = int(obj.get("hashHit") or 0)
                EVAL_STATE["strictAccuracy"] = obj.get("strictAccuracy")
                EVAL_STATE["seconds"] = obj.get("seconds")
                EVAL_STATE["done"] = EVAL_STATE["total"]


# --------------------------------------------------------------------------- argv / validation


def _as_int(v, name, lo, hi):
    try:
        n = int(float(v))
    except (TypeError, ValueError):
        raise ValueError(f"{name} 必须是整数 / must be an integer")
    if not (lo <= n <= hi):
        raise ValueError(f"{name} 需在 {lo}–{hi} 之间 / out of range")
    return n


def _as_float(v, name, lo, hi):
    try:
        n = float(v)
    except (TypeError, ValueError):
        raise ValueError(f"{name} 必须是数字 / must be a number")
    if not (lo <= n <= hi):
        raise ValueError(f"{name} 需在 {lo}–{hi} 之间 / out of range")
    return n


def _split_extra(raw: str) -> list[str]:
    raw = str(raw or "").strip()
    if not raw:
        return []
    if len(raw) > 2000:
        raise ValueError("extraArgs too long / 额外参数过长")
    if "\x00" in raw:
        raise ValueError("invalid extraArgs / 额外参数非法")
    try:
        toks = shlex.split(raw, posix=False)
    except ValueError as exc:
        raise ValueError(f"extraArgs 解析失败 / cannot parse extraArgs: {exc}")
    clean = []
    for t in toks:
        if len(t) >= 2 and t[0] == t[-1] and t[0] in ("'", '"'):
            t = t[1:-1]
        clean.append(t)
    if any(t in ("--model", "--train", "--out") for t in clean):
        raise ValueError("extraArgs 不能覆盖 --model / --train / --out")
    return clean


def validate_start(body: dict) -> dict:
    model = str(body.get("model") or default_model()).strip().strip('"')
    train = str(body.get("train") or "").strip().strip('"')
    if not model:
        raise ValueError("请填写模型路径 / model path is required")
    if model.startswith("ollama:"):
        raise ValueError("Ollama GGUF 模型不能作为 QLoRA 底模 / Ollama GGUF cannot be the QLoRA base model")
    if not Path(model).is_dir() or not (Path(model) / "config.json").is_file():
        raise ValueError("模型路径必须是本地 HuggingFace 模型目录（含 config.json） / model must be a local HF dir with config.json")
    if not train:
        raise ValueError("请选择或填写训练数据路径 / training data path is required")
    tp = Path(train)
    if not tp.is_file():
        raise ValueError("训练数据文件不存在 / training data file not found")
    if tp.name.lower() != "train.jsonl":
        raise ValueError("训练脚本要求文件名为 train.jsonl（不能是 holdout / eval） / filename must be train.jsonl")
    d = tp.resolve().parent
    if (d / "train.sha256").is_file():
        exp = (d / "train.sha256").read_text(encoding="utf-8").strip().split()[0].lower()
        if exp:
            try:
                got = sha256_file(tp.resolve())
            except Exception as exc:  # noqa: BLE001
                raise ValueError(f"无法计算 train.sha256: {exc}")
            if got != exp:
                raise ValueError("train.sha256 不匹配：数据可能被改动，已阻止开训 / train.sha256 mismatch")
    rows = count_rows(tp)
    if rows <= 0:
        raise ValueError("训练数据为空 / dataset is empty")
    epochs = _as_float(body.get("epochs", DEFAULTS["epochs"]), "epochs", 0.1, 20)
    max_len = _as_int(body.get("maxLen", DEFAULTS["maxLen"]), "maxLen", 128, 8192)
    batch = _as_int(body.get("batch", DEFAULTS["batch"]), "batch", 1, 8)
    grad = _as_int(body.get("gradAccum", DEFAULTS["gradAccum"]), "gradAccum", 1, 128)
    lr = _as_float(body.get("lr", DEFAULTS["lr"]), "lr", 1e-7, 1e-2)
    r = _as_int(body.get("r", DEFAULTS["r"]), "r", 1, 128)
    alpha = _as_int(body.get("alpha", DEFAULTS["alpha"]), "alpha", 1, 256)
    seed = _as_int(body.get("seed", DEFAULTS["seed"]), "seed", 0, 2_000_000_000)
    max_steps = _as_int(body.get("maxSteps", 0), "maxSteps", 0, 100_000)
    label = str(body.get("label") or "").strip()[:80]
    extra_raw = str(body.get("extraArgs") or "")
    extra = _split_extra(extra_raw)
    if epochs == 1 and rows < 2 * grad:
        raise ValueError(f"1 epoch smoke 模式要求 rows ≥ 2×grad_accum（当前 {rows} < {2*grad}） / need more rows or smaller gradAccum")
    return {"model": model, "train": str(tp.resolve()), "trainRows": rows, "epochs": epochs,
            "maxLen": max_len, "batch": batch, "gradAccum": grad, "lr": lr, "r": r,
            "alpha": alpha, "seed": seed, "maxSteps": max_steps, "label": label,
            "extraArgs": extra_raw, "extraArgList": extra}


def build_command(opt: dict, out_dir: str | Path = "<run-dir>") -> list[str]:
    cmd = [sys.executable, str(TRAIN_SCRIPT), "--model", opt["model"], "--train", opt["train"],
           "--out", str(out_dir), "--max-len", str(opt["maxLen"]), "--batch", str(opt["batch"]),
           "--grad-accum", str(opt["gradAccum"]), "--lr", str(opt["lr"]), "--r", str(opt["r"]),
           "--alpha", str(opt["alpha"]), "--seed", str(opt["seed"])]
    if abs(opt["epochs"] - 1.0) < 1e-9:
        cmd.append("--smoke")
    else:
        cmd += ["--epochs", str(opt["epochs"])]
    if opt.get("maxSteps"):
        cmd += ["--max-steps", str(opt["maxSteps"])]
    cmd += opt.get("extraArgList", [])
    return cmd


def _estimate(opt: dict) -> dict:
    per_epoch = max(1, math.ceil(opt["trainRows"] / opt["gradAccum"]))
    total = max(1, int(round(per_epoch * opt["epochs"])))
    if opt.get("maxSteps"):
        total = min(total, opt["maxSteps"])
    return {"stepsPerEpoch": per_epoch, "totalSteps": total}


def preflight(body: dict) -> dict:
    opt = validate_start(body)
    est = _estimate(opt)
    warnings = []
    if opt["maxLen"] > 2048:
        warnings.append("maxLen > 2048: 16GB 卡可能 OOM / may OOM on 16GB")
    if opt["lr"] > 2e-4:
        warnings.append("lr > 2e-4 可能不稳定 / may be unstable")
    try:
        cfg = json.loads((Path(opt["model"]) / "config.json").read_text(encoding="utf-8"))
        tc = cfg.get("text_config") if isinstance(cfg.get("text_config"), dict) else {}
        ctx = (cfg.get("max_position_embeddings") or cfg.get("max_sequence_length")
               or tc.get("max_position_embeddings") or tc.get("max_sequence_length"))
        if isinstance(ctx, (int, float)) and ctx < opt["maxLen"]:
            warnings.append(f"maxLen {opt['maxLen']} > model context {int(ctx)} / 超出模型上下文")
    except Exception:
        pass
    return {"ok": True, "opt": opt, "command": build_command(opt), "estimate": est,
            "warnings": warnings, "trainRows": opt["trainRows"]}


# --------------------------------------------------------------------------- training runner


def _eval_running() -> bool:
    return EVAL_PROC is not None and EVAL_PROC.poll() is None


def _queue_public():
    with LOCK:
        return [{"id": q["id"], "label": q.get("label", ""), "train": q.get("train"),
                 "trainName": Path(str(q.get("train", ""))).parent.name,
                 "trainRows": q.get("trainRows"), "epochs": q.get("epochs"),
                 "createdAt": q.get("createdAt")} for q in QUEUE]


def _enqueue(body: dict) -> dict:
    global QUEUE_SEQ
    opt = validate_start(body)
    with LOCK:
        QUEUE_SEQ += 1
        q = {"id": f"q-{int(time.time())}-{QUEUE_SEQ}", "body": dict(body), "label": opt["label"],
             "train": opt["train"], "trainRows": opt["trainRows"], "epochs": opt["epochs"],
             "createdAt": now_iso()}
        QUEUE.append(q)
        pos = len(QUEUE)
    return {"ok": True, "queued": True, "queueId": q["id"], "position": pos}


def start_run(body: dict):
    global ACTIVE_PROC, READER, STOP_REQUESTED
    with LOCK:
        if ACTIVE_PROC is not None and ACTIVE_PROC.poll() is None:
            raise ValueError("已有训练正在运行，可加入队列或先停止 / a training run is already active (queue it or stop it)")
        if _eval_running():
            raise ValueError("严格评测正在运行，请等它结束 / strict evaluation is running")
    opt = validate_start(body)
    run_id = time.strftime("run-%Y%m%d-%H%M%S")
    out_dir = RUNS_DIR / run_id
    i = 1
    while out_dir.exists():
        i += 1
        run_id = time.strftime("run-%Y%m%d-%H%M%S") + f"-{i}"
        out_dir = RUNS_DIR / run_id
    out_dir.mkdir(parents=True, exist_ok=True)
    log_path = out_dir / "train.log"
    cmd = build_command(opt, out_dir)
    env = os.environ.copy()
    env.update({"USE_HUB_KERNELS": "NO", "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
                "PYTORCH_CUDA_ALLOC_CONF": "garbage_collection_threshold:0.8,max_split_size_mb:128",
                "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"})
    started = time.time()
    with open(log_path, "w", encoding="utf-8") as f:
        f.write(f"# Nautilus LoRA Studio {APP_VERSION} · {run_id}\n# started {now_iso()}\n# command: " + " ".join(cmd) + "\n\n")
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        proc = subprocess.Popen(cmd, cwd=str(REPO), env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                                errors="replace", bufsize=1, creationflags=flags)
    except Exception as exc:  # noqa: BLE001
        _write_meta(run_id, {"runId": run_id, "status": "failed", "startedAt": now_iso(),
                             "args": opt, "command": cmd, "train": opt["train"], "model": opt["model"],
                             "epochs": opt["epochs"], "label": opt["label"], "error": str(exc)})
        raise ValueError(f"启动训练失败 / failed to launch: {exc}")
    est = _estimate(opt)
    with LOCK:
        STOP_REQUESTED = False
        ACTIVE_PROC = proc
        STATE.update({
            "status": "running", "runId": run_id, "outDir": str(out_dir), "logPath": str(log_path),
            "startedAt": now_iso(), "finishedAt": None, "elapsed": 0,
            "step": 0, "totalSteps": est["totalSteps"], "percent": 0, "error": None, "report": None,
            "logTail": [], "args": opt, "label": opt["label"], "command": cmd,
            "_startedAtTs": started,
        })
        # a fresh training run makes any previous eval summary stale for the monitor
        EVAL_STATE.update({"status": "idle", "runId": None, "error": None, "logTail": [],
                           "done": 0, "total": 0, "strictHit": 0, "hashHit": 0,
                           "strictAccuracy": None, "seconds": None, "outPath": None,
                           "startedAt": None, "finishedAt": None})
        READER = threading.Thread(target=_reader_loop, args=(proc, run_id, out_dir, log_path), daemon=True)
        READER.start()
    _write_meta(run_id, {"runId": run_id, "status": "running", "startedAt": now_iso(),
                         "args": opt, "command": cmd, "outDir": str(out_dir), "logPath": str(log_path),
                         "train": opt["train"], "model": opt["model"], "epochs": opt["epochs"],
                         "label": opt["label"]})
    return {"ok": True, "runId": run_id, "outDir": str(out_dir), "totalSteps": est["totalSteps"]}


def _start_next_queued():
    with LOCK:
        if not QUEUE:
            return
        if ACTIVE_PROC is not None and ACTIVE_PROC.poll() is None:
            return
        item = QUEUE.pop(0)
    try:
        start_run(item["body"])
    except Exception as exc:  # noqa: BLE001
        with LOCK:
            STATE["error"] = f"队列任务启动失败 / queued item failed to start: {exc}"


def _reader_loop(proc, run_id: str, out_dir: Path, log_path: Path):
    global ACTIVE_PROC, STOP_REQUESTED
    rc = None
    try:
        assert proc.stdout is not None
        with open(log_path, "a", encoding="utf-8", errors="replace", buffering=1) as logf:
            for line in proc.stdout:
                logf.write(line if line.endswith("\n") else line + "\n")
                _push_log_line(line)
        rc = proc.wait()
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        with LOCK:
            STATE["error"] = f"读取训练输出失败 / log reader failed: {exc}"
        rc = -1
    report = None
    rp = out_dir / "report.json"
    if rc == 0 and rp.is_file():
        try:
            report = _summ_report(json.loads(rp.read_text(encoding="utf-8")))
        except Exception as exc:  # noqa: BLE001
            with LOCK:
                STATE["error"] = f"report.json 解析失败 / invalid report.json: {exc}"
    with LOCK:
        was_stopped = STOP_REQUESTED
        if was_stopped:
            STATE["status"] = "stopped"
        elif rc == 0:
            STATE["status"] = "done"
            STATE["report"] = report
            STATE["percent"] = 100.0
            STATE["step"] = STATE.get("step") or (report or {}).get("steps") or STATE.get("totalSteps")
            STATE["totalSteps"] = STATE.get("totalSteps") or STATE["step"]
        else:
            STATE["status"] = "failed"
            STATE["error"] = STATE.get("error") or f"训练进程退出 / training exited with code {rc}"
        STATE["finishedAt"] = now_iso()
        if STATE.get("_startedAtTs"):
            STATE["elapsed"] = round(time.time() - STATE["_startedAtTs"], 1)
        snapshot = dict(STATE)
    ACTIVE_PROC = None
    STOP_REQUESTED = False
    _write_meta(run_id, {"status": snapshot["status"], "finishedAt": snapshot.get("finishedAt"),
                         "error": snapshot.get("error"), "report": report})
    if not was_stopped:
        _start_next_queued()


def stop_run():
    global STOP_REQUESTED
    with LOCK:
        proc = ACTIVE_PROC
        if proc is None or proc.poll() is not None:
            return {"ok": True, "message": "no active training / 当前没有运行中的训练"}
        STOP_REQUESTED = True
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, timeout=15)
        else:
            proc.terminate()
    except Exception as exc:  # noqa: BLE001
        with LOCK:
            STOP_REQUESTED = False
        raise ValueError(f"停止失败 / stop failed: {exc}")
    return {"ok": True, "message": "已发送停止请求 / stop requested"}


def clear_queue():
    with LOCK:
        n = len(QUEUE)
        QUEUE.clear()
    return {"ok": True, "cleared": n}


# --------------------------------------------------------------------------- eval runner


def _eval_command(run_id: str, eval_path: str, max_new: int, limit: int, out_path: Path) -> list[str]:
    rd = _run_dir(run_id)
    meta = {}
    try:
        meta = json.loads((rd / "meta.json").read_text(encoding="utf-8"))
    except Exception:
        pass
    base_model = (meta.get("args") or {}).get("model") or (meta.get("model")) or default_model()
    cmd = [sys.executable, str(EVAL_SCRIPT), "--model", base_model,
           "--adapter", str(rd), "--eval", eval_path, "--out", str(out_path),
           "--load-4bit", "--max-new", str(max_new)]
    if limit > 0:
        cmd += ["--limit", str(limit)]
    return cmd


def start_eval(body: dict):
    global EVAL_PROC, EVAL_READER, EVAL_STOP
    with LOCK:
        if ACTIVE_PROC is not None and ACTIVE_PROC.poll() is None:
            raise ValueError("训练进行中，不能启动评测 / training is active")
        if EVAL_PROC is not None and EVAL_PROC.poll() is None:
            raise ValueError("已有评测正在运行 / an evaluation is already running")
    run_id = str(body.get("runId") or STATE.get("runId") or "")
    rd = _run_dir(run_id)
    if not (rd / "adapter_config.json").is_file():
        raise ValueError("该 run 没有 adapter，不能评测 / no adapter in this run")
    eval_path = str(body.get("evalPath") or default_eval_path() or "").strip().strip('"')
    if not eval_path or not Path(eval_path).is_file():
        raise ValueError("评测数据文件不存在，请填写冻结 holdout 路径 / eval file not found")
    max_new = _as_int(body.get("maxNew", 512), "maxNew", 64, 2048)
    limit = _as_int(body.get("limit", 0), "limit", 0, 1000)
    if not EVAL_SCRIPT.is_file():
        raise ValueError("eval_strict.py missing / 评测脚本缺失")
    out_path = rd / "strict_eval.json"
    log_path = rd / "strict_eval.log"
    cmd = _eval_command(run_id, eval_path, max_new, limit, out_path)
    env = os.environ.copy()
    env.update({"USE_HUB_KERNELS": "NO", "HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1",
                "PYTHONIOENCODING": "utf-8", "PYTHONUNBUFFERED": "1"})
    flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    with open(log_path, "w", encoding="utf-8") as f:
        f.write(f"# strict eval {run_id}\n# command: " + " ".join(cmd) + "\n\n")
    try:
        proc = subprocess.Popen(cmd, cwd=str(REPO), env=env, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=True, encoding="utf-8",
                                errors="replace", bufsize=1, creationflags=flags)
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"启动评测失败 / failed to launch eval: {exc}")
    started = time.time()
    with LOCK:
        EVAL_STOP = False
        EVAL_PROC = proc
        EVAL_STATE.update({"status": "running", "runId": run_id, "evalPath": eval_path,
                           "maxNew": max_new, "limit": limit, "done": 0, "total": limit or 0,
                           "strictHit": 0, "hashHit": 0, "strictAccuracy": None, "seconds": None,
                           "error": None, "logTail": [], "outPath": str(out_path),
                           "startedAt": now_iso(), "finishedAt": None, "_startedAtTs": started})
        EVAL_READER = threading.Thread(target=_eval_reader_loop,
                                       args=(proc, run_id, rd, out_path, log_path), daemon=True)
        EVAL_READER.start()
    return {"ok": True, "runId": run_id, "total": limit or None}


def _eval_reader_loop(proc, run_id: str, rd: Path, out_path: Path, log_path: Path):
    global EVAL_PROC
    rc = None
    try:
        assert proc.stdout is not None
        with open(log_path, "a", encoding="utf-8", errors="replace", buffering=1) as logf:
            for line in proc.stdout:
                logf.write(line if line.endswith("\n") else line + "\n")
                _push_eval_line(line)
        rc = proc.wait()
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc()
        with LOCK:
            EVAL_STATE["error"] = f"读取评测输出失败 / eval reader failed: {exc}"
        rc = -1
    summary = None
    if rc == 0 and out_path.is_file():
        try:
            raw = json.loads(out_path.read_text(encoding="utf-8"))
            summary = {"total": raw.get("total"), "strictHit": raw.get("strictHit"),
                       "strictAccuracy": raw.get("strictAccuracy"), "hashHit": raw.get("hashHit"),
                       "maxNew": raw.get("maxNew"), "seconds": raw.get("seconds")}
        except Exception as exc:  # noqa: BLE001
            with LOCK:
                EVAL_STATE["error"] = f"评测结果解析失败 / invalid eval result: {exc}"
    with LOCK:
        if rc == 0 and summary is not None:
            EVAL_STATE.update({"status": "done", "strictHit": summary.get("strictHit") or 0,
                               "hashHit": summary.get("hashHit") or 0,
                               "strictAccuracy": summary.get("strictAccuracy"),
                               "total": summary.get("total") or EVAL_STATE.get("total"),
                               "done": summary.get("total") or EVAL_STATE.get("done"),
                               "seconds": summary.get("seconds"),
                               "finishedAt": now_iso()})
        elif rc == 0:
            EVAL_STATE.update({"status": "failed", "error": EVAL_STATE.get("error") or "评测输出缺失 / eval output missing",
                               "finishedAt": now_iso()})
        else:
            EVAL_STATE.update({"status": "failed", "error": EVAL_STATE.get("error") or f"评测进程退出 / eval exited {rc}",
                               "finishedAt": now_iso()})
    EVAL_PROC = None


def stop_eval():
    global EVAL_STOP
    with LOCK:
        proc = EVAL_PROC
        if proc is None or proc.poll() is not None:
            return {"ok": True, "message": "no active evaluation / 当前没有运行中的评测"}
        EVAL_STOP = True
    try:
        if os.name == "nt":
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True, timeout=15)
        else:
            proc.terminate()
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"stop eval failed: {exc}")
    with LOCK:
        EVAL_STATE["status"] = "stopped"
        EVAL_STATE["finishedAt"] = now_iso()
    return {"ok": True}


# --------------------------------------------------------------------------- runs admin


def delete_run(body: dict):
    run_id = str(body.get("runId") or "")
    d = _run_dir(run_id)
    with LOCK:
        if (ACTIVE_PROC is not None and STATE.get("runId") == run_id):
            raise ValueError("运行中的 run 不能删除 / cannot delete the active run")
        if EVAL_PROC is not None and EVAL_STATE.get("runId") == run_id and EVAL_PROC.poll() is None:
            raise ValueError("评测中的 run 不能删除 / cannot delete a run during evaluation")
    if not d.is_dir():
        raise ValueError("run not found / run 不存在")
    shutil.rmtree(d)
    if STATE.get("runId") == run_id:
        with LOCK:
            STATE.update({"status": "idle", "runId": None, "outDir": None, "logPath": None,
                          "step": 0, "totalSteps": 0, "percent": 0, "report": None,
                          "error": None, "label": "", "logTail": [], "command": None,
                          "startedAt": None, "finishedAt": None, "elapsed": 0})
    return {"ok": True, "deleted": run_id}


def read_artifact(run_id: str, name: str) -> tuple[bytes, str]:
    rd = _run_dir(run_id)
    allowed = {"train.log": "text/plain; charset=utf-8", "report.json": "application/json; charset=utf-8",
               "strict_eval.json": "application/json; charset=utf-8", "meta.json": "application/json; charset=utf-8"}
    if name not in allowed:
        raise ValueError("artifact not allowed")
    p = rd / name
    if not p.is_file():
        raise ValueError(f"artifact not found: {name}")
    return p.read_bytes(), allowed[name]


def open_dir(body: dict):
    run_id = str(body.get("runId") or STATE.get("runId") or "")
    if run_id:
        d = _run_dir(run_id)
    else:
        d = Path(STATE.get("outDir") or RUNS_DIR)
    if not d.is_dir():
        raise ValueError("目录不存在 / directory not found")
    try:
        if os.name == "nt":
            os.startfile(str(d))  # type: ignore[attr-defined]
        elif sys.platform == "darwin":
            subprocess.Popen(["open", str(d)])
        else:
            subprocess.Popen(["xdg-open", str(d)])
    except Exception as exc:  # noqa: BLE001
        raise ValueError(f"cannot open directory: {exc}")
    return {"ok": True, "path": str(d)}


# --------------------------------------------------------------------------- state snapshot


def public_state():
    with LOCK:
        st = dict(STATE)
        started = STATE.get("_startedAtTs")
        st["logTail"] = list(STATE.get("logTail", [])[-180:])
        st["active"] = ACTIVE_PROC is not None and ACTIVE_PROC.poll() is None
        st["elapsed"] = round(time.time() - started, 1) if (st["status"] == "running" and started) else STATE.get("elapsed", 0)
        st.pop("_startedAtTs", None)
        st["queue"] = _queue_public()
        ev = dict(EVAL_STATE)
        ev["active"] = EVAL_PROC is not None and EVAL_PROC.poll() is None
        ev["logTail"] = list(EVAL_STATE.get("logTail", [])[-120:])
        ev["elapsed"] = round(time.time() - EVAL_STATE["_startedAtTs"], 1) if (ev["status"] == "running" and EVAL_STATE.get("_startedAtTs")) else 0
        ev.pop("_startedAtTs", None)
        st["eval"] = ev
    now = time.time()
    if not GPU_CACHE["value"] or now - GPU_CACHE["at"] > 4:
        GPU_CACHE.update({"at": now, "value": gpu_info()})
    st["gpu"] = GPU_CACHE["value"]
    st["runs"] = recent_runs()
    st["disk"] = disk_info()
    st["version"] = APP_VERSION
    st["now"] = time.time()
    return st


def public_bootstrap():
    models = scan_models()
    ds = list_datasets(force=True)
    pres = list_presets()
    return {
        "version": APP_VERSION, "defaults": DEFAULTS, "models": models,
        "datasets": ds, "presets": pres, "defaultModel": default_model(),
        "defaultDataset": default_dataset(), "evalDefault": default_eval_path(),
        "evalScript": EVAL_SCRIPT.is_file(), "env": env_check(),
        "paths": {"repo": str(REPO), "workspace": str(WORKSPACE), "studio": str(HERE),
                  "models": str(MODEL_DIR), "runs": str(RUNS_DIR), "datasets": str(DATASETS_DIR)},
        "trainScript": str(TRAIN_SCRIPT), "logFree": disk_info(),
    }


# --------------------------------------------------------------------------- HTTP handler


class Handler(BaseHTTPRequestHandler):
    server_version = "NautilusLoRAStudio/" + APP_VERSION

    def _send(self, obj, status=200, ctype="application/json; charset=utf-8", extra_headers=None):
        payload = obj if isinstance(obj, (bytes, bytearray)) else json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _read_json(self):
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n > 512 * 1024:
                raise ValueError("request too large")
            raw = self.rfile.read(n) if n else b"{}"
            obj = json.loads(raw.decode("utf-8"))
            if not isinstance(obj, dict):
                raise ValueError("JSON object required")
            return obj
        except Exception as exc:  # noqa: BLE001
            raise ValueError(f"bad request body: {exc}")

    def log_message(self, fmt, *args):
        pass

    def do_GET(self):  # noqa: N802
        try:
            u = urlparse(self.path)
            if u.path in ("/", "/index.html"):
                self._send(STATIC_INDEX.read_bytes(), 200, "text/html; charset=utf-8")
            elif u.path == "/api/state":
                self._send(public_state())
            elif u.path == "/api/bootstrap":
                self._send(public_bootstrap())
            elif u.path == "/api/datasets":
                self._send({"datasets": list_datasets(force=True)})
            elif u.path == "/api/models":
                force = (parse_qs(u.query).get("refresh") or ["0"])[0] == "1"
                self._send({"models": scan_models(force=force)})
            elif u.path == "/api/presets":
                self._send({"presets": list_presets(), "builtin": BUILTIN_PRESETS})
            elif u.path == "/api/queue":
                self._send({"queue": _queue_public()})
            elif u.path == "/api/dataset":
                q = parse_qs(u.query)
                p = (q.get("path") or [""])[0]
                if not p:
                    self._send({"error": "missing path"}, 400); return
                path = Path(p)
                info = dataset_checks(path)
                info["samples"] = sample_from_dataset(path) if info.get("exists") else []
                self._send(info)
            elif u.path == "/api/artifact":
                q = parse_qs(u.query)
                run_id = (q.get("run") or [""])[0]
                name = (q.get("name") or ["train.log"])[0]
                data, ctype = read_artifact(run_id, name)
                headers = {"Content-Disposition": f'inline; filename="{run_id}-{name}"'}
                self._send(data, 200, ctype, headers)
            elif u.path == "/favicon.ico":
                self._send(b"", 204, "image/x-icon")
            elif u.path == "/health":
                self._send({"ok": True, "version": APP_VERSION})
            else:
                self._send({"error": "not found"}, 404)
        except ValueError as exc:
            self._send({"error": str(exc)}, 400)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._send({"error": str(exc)}, 500)

    def do_POST(self):  # noqa: N802
        try:
            u = urlparse(self.path)
            path = u.path
            if path == "/api/start":
                body = self._read_json()
                if body.get("queue") and (ACTIVE_PROC is not None and ACTIVE_PROC.poll() is None):
                    self._send(_enqueue(body)); return
                self._send(start_run(body))
            elif path == "/api/queue/add":
                body = self._read_json()
                self._send(_enqueue(body))
            elif path == "/api/queue/clear":
                self._send(clear_queue())
            elif path == "/api/stop":
                self._send(stop_run())
            elif path == "/api/validate":
                self._send(preflight(self._read_json()))
            elif path == "/api/dataset/health":
                body = self._read_json()
                p = str(body.get("path") or "")
                if not p:
                    self._send({"error": "missing path"}, 400); return
                self._send(dataset_health(Path(p)))
            elif path == "/api/dataset/create":
                self._send(create_dataset(self._read_json()))
            elif path == "/api/model/inspect":
                body = self._read_json()
                self._send(inspect_model(str(body.get("path") or "")))
            elif path == "/api/presets/save":
                self._send(save_preset(self._read_json()))
            elif path == "/api/presets/delete":
                self._send(delete_preset(self._read_json()))
            elif path == "/api/runs/delete":
                self._send(delete_run(self._read_json()))
            elif path == "/api/open-dir":
                self._send(open_dir(self._read_json()))
            elif path == "/api/eval/start":
                self._send(start_eval(self._read_json()))
            elif path == "/api/eval/stop":
                self._send(stop_eval())
            else:
                self._send({"error": "not found"}, 404)
        except ValueError as exc:
            self._send({"error": str(exc)}, 400)
        except Exception as exc:  # noqa: BLE001
            traceback.print_exc()
            self._send({"error": "internal error: " + str(exc)}, 500)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    ap = argparse.ArgumentParser(description="Nautilus LoRA Studio local UI")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--open", action="store_true", help="open the UI in the default browser")
    ap.add_argument("--version", action="version", version=APP_VERSION)
    args = ap.parse_args()
    if not RUNS_DIR.exists():
        RUNS_DIR.mkdir(parents=True, exist_ok=True)

    # If this UI already answers on the port, just open the browser.
    try:
        s = socket.create_connection((args.host, args.port), timeout=0.4)
        s.close()
        url = f"http://{args.host}:{args.port}/"
        print(f"LoRA Studio 已在运行 / already running: {url}", flush=True)
        if args.open:
            webbrowser.open(url)
        return
    except OSError:
        pass

    httpd = Server((args.host, args.port), Handler)
    actual_port = httpd.server_address[1]
    url = f"http://{args.host}:{actual_port}/"
    print(f"LoRA Studio {APP_VERSION}: {url}", flush=True)
    print("Press Ctrl+C to stop / 按 Ctrl+C 停止服务。", flush=True)
    if args.open:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
