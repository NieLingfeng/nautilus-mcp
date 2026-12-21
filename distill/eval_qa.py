#!/usr/bin/env python3
"""评测记忆/方法卡命中率：代码类按完整代号精确匹配，文本类按包含匹配。

holdout 冻结校验：若评测文件旁存在 holdout.sha256，则先校验文件 SHA-256；不一致直接拒绝评测。
评测脚本是唯一读取 holdout.jsonl 的训练侧脚本；train_qlora.py / train_dpo.py 禁止读取它。
"""
import argparse
import hashlib
import json
import os
import re

import torch
from datasets import load_dataset
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from peft import PeftModel

CODE_RE = re.compile(r"[A-Za-z]{1,8}-\d{2,8}")


def norm(s):
    return re.sub(r"\s+", " ", str(s)).strip().lower()


def verify_holdout(path, allow_unverified=False):
    """fail-closed：缺冻结哈希/哈希不符/多来源冲突一律拒绝；仅显式 --allow-unverified-eval 用于开发期。"""
    d = os.path.dirname(os.path.abspath(path))
    sources = {}
    sha_file = os.path.join(d, "holdout.sha256")
    if os.path.exists(sha_file):
        sources["holdout.sha256"] = open(sha_file, encoding="utf-8").read().strip().split()[0].lower()
    meta_file = os.path.join(d, "holdout.meta.json")
    if os.path.exists(meta_file):
        try:
            h = str(json.load(open(meta_file, encoding="utf-8")).get("sha256", "")).lower()
            if h:
                sources["holdout.meta.json"] = h
        except Exception:
            raise SystemExit("invalid holdout.meta.json")
    manifest_file = os.path.join(d, "manifest.json")
    if os.path.exists(manifest_file):
        try:
            h = str((json.load(open(manifest_file, encoding="utf-8")).get("holdout") or {}).get("sha256", "")).lower()
            if h:
                sources["manifest.json"] = h
        except Exception:
            raise SystemExit("invalid manifest.json")
    if not sources:
        if allow_unverified:
            return {"verified": False, "note": "unverified eval allowed by --allow-unverified-eval"}
        raise SystemExit("holdout hash sources missing (holdout.sha256/meta/manifest); refusing unverified eval")
    if len(set(sources.values())) > 1:
        raise SystemExit("conflicting holdout hashes across sources: " + json.dumps(sources))
    expected = next(iter(sources.values()))
    digest = hashlib.sha256(open(path, "rb").read()).hexdigest()
    if digest != expected:
        raise SystemExit(f"holdout hash mismatch: expected {expected}, got {digest} (frozen holdout tampered)")
    # mtime/size guard (fail-closed): catches edits even when sha records were rewritten too.
    guard_file = os.path.join(d, "holdout.guard.json")
    if os.path.exists(guard_file):
        try:
            g = json.load(open(guard_file, encoding="utf-8"))
            st = os.stat(path)
            if str(g.get("sha256", "")).lower() != digest:
                raise SystemExit("holdout.guard.json sha256 mismatch")
            if int(g.get("size", -1)) != st.st_size:
                raise SystemExit(f"holdout size mismatch: guard {g.get('size')} vs actual {st.st_size}")
            if int(g.get("mtime_ns", -1)) != st.st_mtime_ns:
                raise SystemExit(f"holdout mtime mismatch: guard {g.get('mtime_ns')} vs actual {st.st_mtime_ns}")
            sources["holdout.guard.json"] = digest
        except SystemExit:
            raise
        except Exception as e:
            raise SystemExit("invalid holdout.guard.json: " + str(e))
    return {"verified": True, "sha256": digest, "sources": list(sources.keys())}


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--adapter", default=None)
    p.add_argument("--eval", required=True, help="holdout.jsonl（或独立 eval.jsonl）")
    p.add_argument("--out", required=True)
    p.add_argument("--max-new", type=int, default=64)
    p.add_argument("--stop", action="append", default=[], help="stop string, repeatable")
    p.add_argument("--load-4bit", action="store_true", help="9B 评测建议 4bit 加载（16GB 卡）")
    p.add_argument("--allow-unverified-eval", action="store_true", help="开发期：允许没有冻结哈希的 eval 文件（报告 verified=false）")
    a = p.parse_args()
    holdout = verify_holdout(a.eval, a.allow_unverified_eval)
    tokenizer = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    use_cuda = torch.cuda.is_available()
    kwargs = {"trust_remote_code": True, "device_map": "auto" if use_cuda else None}
    if a.load_4bit and use_cuda:
        kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.bfloat16,
        )
    else:
        kwargs["torch_dtype"] = torch.bfloat16 if use_cuda else torch.float32
    model = AutoModelForCausalLM.from_pretrained(a.model, **kwargs)
    if a.adapter:
        model = PeftModel.from_pretrained(model, a.adapter)
    model.eval()
    rows = load_dataset("json", data_files=a.eval, split="train")
    exact_hit = contains_hit = 0
    results = []
    for ex in rows:
        messages = ex["messages"]
        prompt_messages = [m for m in messages if m["role"] != "assistant"]
        try:
            prompt = tokenizer.apply_chat_template(prompt_messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)
        except TypeError:
            prompt = tokenizer.apply_chat_template(prompt_messages, tokenize=False, add_generation_prompt=True)
        inputs = tokenizer(prompt, return_tensors="pt").to(model.device)
        with torch.no_grad():
            out = model.generate(**inputs, max_new_tokens=a.max_new, do_sample=False, stop_strings=a.stop or None, tokenizer=tokenizer)
        text = tokenizer.decode(out[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
        for stop in a.stop:
            if stop and stop in text:
                text = text.split(stop)[0]
        target = norm(next((m["content"] for m in messages if m["role"] == "assistant"), ""))
        code_target = CODE_RE.fullmatch(target) is not None
        if code_target:
            match = CODE_RE.search(text)
            exact = match is not None and norm(match.group(0)) == target
        else:
            exact = norm(text) == target
        contains = target != "" and target in norm(text)
        exact_hit += int(exact)
        contains_hit += int(contains)
        results.append({"ok": exact, "exact": exact, "contains": contains,
                        "codeTarget": code_target, "target": target[:200], "output": text[:300]})
    total = len(rows)
    report = {"total": total, "exactHit": exact_hit, "exactAccuracy": exact_hit / max(1, total),
              "containsHit": contains_hit, "containsAccuracy": contains_hit / max(1, total),
              "holdout": holdout, "resultsTotal": len(results), "resultsTruncated": False, "results": results}
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps({k: report[k] for k in ["exactAccuracy", "containsAccuracy", "exactHit", "containsHit", "total"]} | {"holdoutVerified": holdout.get("verified")}))


if __name__ == "__main__":
    main()
