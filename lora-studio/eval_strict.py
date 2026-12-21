#!/usr/bin/env python3
"""Strict GSM8K final-answer eval (extract ####/last number; compare numeric exact).

Independent from eval_qa's contains metric. Saves full outputs so audits can recompute.
"""
import argparse, hashlib, json, os, re, time
from decimal import Decimal, InvalidOperation

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from peft import PeftModel

SUFFIX = "\n请逐步推理，并在最后一行只写 `#### <最终数字>`。"
NUM_RE = re.compile(r"(?<![\w.])[-+]?\d[\d,]*(?:\.\d+)?(?!\w|\.\d)")


def norm_num(s):
    s = str(s).strip().replace(",", "").replace("$", "").replace("%", "")
    s = s.rstrip(".")
    try:
        d = Decimal(s)
    except (InvalidOperation, ValueError):
        return None
    if d == d.to_integral():
        return str(int(d))
    return format(d.normalize(), "f")


def extract_final(text):
    # prefer explicit #### marker (training format)
    m = list(re.finditer(r"####\s*([^\n]+)", text))
    if m:
        chunk = m[-1].group(1)
        nums = NUM_RE.findall(chunk)
        if nums:
            return norm_num(nums[-1]), "hash"
    # fallback: last numeric token in output
    nums = NUM_RE.findall(text)
    if nums:
        return norm_num(nums[-1]), "last-number"
    return None, "none"


def verify_holdout(eval_path):
    """Fail-closed: holdout.sha256 + holdout.meta.json + manifest.json must agree with the eval file."""
    d = os.path.dirname(os.path.abspath(eval_path))
    sources = {}
    p = os.path.join(d, "holdout.sha256")
    if os.path.exists(p):
        sources["holdout.sha256"] = open(p, encoding="utf-8").read().strip().split()[0].lower()
    p = os.path.join(d, "holdout.meta.json")
    if os.path.exists(p):
        h = str(json.load(open(p, encoding="utf-8")).get("sha256", "")).lower()
        if h:
            sources["holdout.meta.json"] = h
    p = os.path.join(d, "manifest.json")
    if os.path.exists(p):
        h = str((json.load(open(p, encoding="utf-8")).get("holdout") or {}).get("sha256", "")).lower()
        if h:
            sources["manifest.json"] = h
    if not sources:
        raise SystemExit("no frozen holdout hash sources next to eval file")
    if len(set(sources.values())) > 1:
        raise SystemExit("conflicting holdout hashes across sources: " + json.dumps(sources))
    digest = hashlib.sha256(open(eval_path, "rb").read()).hexdigest()
    if digest != next(iter(sources.values())):
        raise SystemExit(f"holdout hash mismatch: expected {next(iter(sources.values()))}, got {digest}")
    # mtime/size guard (fail-closed): catches silent edits even if someone also rewrites the sha record.
    guard = os.path.join(d, "holdout.guard.json")
    if not os.path.exists(guard):
        raise SystemExit("holdout.guard.json missing; refusing eval without mtime/size guard")
    g = json.load(open(guard, encoding="utf-8"))
    st = os.stat(eval_path)
    if str(g.get("sha256", "")).lower() != digest:
        raise SystemExit("holdout.guard.json sha256 mismatch")
    if int(g.get("size", -1)) != st.st_size:
        raise SystemExit(f"holdout size mismatch: guard {g.get('size')} vs actual {st.st_size}")
    if int(g.get("mtime_ns", -1)) != st.st_mtime_ns:
        raise SystemExit(f"holdout mtime mismatch: guard {g.get('mtime_ns')} vs actual {st.st_mtime_ns}")
    sources["holdout.guard.json"] = digest
    return {"verified": True, "sha256": digest, "sources": list(sources)}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--adapter", default=None)
    p.add_argument("--eval", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--load-4bit", action="store_true")
    p.add_argument("--max-new", type=int, default=384)
    p.add_argument("--limit", type=int, default=0)
    p.add_argument("--no-suffix", action="store_true")
    a = p.parse_args()
    holdout = verify_holdout(a.eval)
    tok = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    use_cuda = torch.cuda.is_available()
    kwargs = {"trust_remote_code": True, "device_map": "auto" if use_cuda else None}
    if a.load_4bit and use_cuda:
        kwargs["quantization_config"] = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.bfloat16)
    else:
        kwargs["torch_dtype"] = torch.bfloat16 if use_cuda else torch.float32
    model = AutoModelForCausalLM.from_pretrained(a.model, **kwargs)
    if a.adapter:
        model = PeftModel.from_pretrained(model, a.adapter)
    model.eval()
    rows = [json.loads(l) for l in open(a.eval, encoding="utf-8") if l.strip()]
    if a.limit > 0:
        rows = rows[:a.limit]
    out = []
    hit = 0
    hash_hit = 0
    t0 = time.time()
    for i, ex in enumerate(rows):
        msgs = ex["messages"]
        user = next((m["content"] for m in msgs if m["role"] == "user"), "")
        if not a.no_suffix:
            user = user + SUFFIX
        prompt = tok.apply_chat_template([{"role": "user", "content": user}], tokenize=False, add_generation_prompt=True, enable_thinking=False)
        inputs = tok(prompt, return_tensors="pt").to(model.device)
        with torch.no_grad():
            gen = model.generate(**inputs, max_new_tokens=a.max_new, do_sample=False)
        text = tok.decode(gen[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
        target_text = next((m["content"] for m in msgs if m["role"] == "assistant"), "")
        gold_num, _ = extract_final(target_text)
        pred_num, kind = extract_final(text)
        ok = pred_num is not None and gold_num is not None and pred_num == gold_num
        hit += int(ok)
        hash_hit += int(ok and kind == "hash")
        out.append({"i": i, "ok": bool(ok), "gold": gold_num, "pred": pred_num, "kind": kind, "output": text})
        print(json.dumps({"i": i, "ok": bool(ok), "gold": gold_num, "pred": pred_num, "kind": kind}), flush=True)
    total = len(rows)
    rep = {"total": total, "strictHit": hit, "strictAccuracy": hit / max(1, total), "hashHit": hash_hit,
           "holdout": holdout,
           "maxNew": a.max_new, "suffix": (not a.no_suffix), "adapter": a.adapter, "seconds": round(time.time() - t0, 1), "results": out}
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=2)
    print(json.dumps({k: rep[k] for k in ["total", "strictHit", "strictAccuracy", "hashHit", "seconds"]}))


if __name__ == "__main__":
    main()
