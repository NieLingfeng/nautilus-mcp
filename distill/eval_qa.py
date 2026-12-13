#!/usr/bin/env python3
"""评测记忆/方法卡命中率：代码类按完整代号精确匹配，文本类按包含匹配。"""
import argparse, json, re
import torch
from datasets import load_dataset
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import PeftModel

CODE_RE = re.compile(r"[A-Za-z]{1,8}-\d{2,8}")

def norm(s):
    return re.sub(r"\s+", " ", str(s)).strip().lower()

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--adapter", default=None)
    p.add_argument("--eval", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--max-new", type=int, default=24)
    p.add_argument("--stop", action="append", default=[], help="stop string, repeatable")
    a = p.parse_args()
    tokenizer = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    model = AutoModelForCausalLM.from_pretrained(a.model, torch_dtype=torch.float32,
        device_map="auto" if torch.cuda.is_available() else None, trust_remote_code=True)
    if a.adapter:
        model = PeftModel.from_pretrained(model, a.adapter)
    model.eval()
    rows = load_dataset("json", data_files=a.eval, split="train")
    exact_hit = contains_hit = 0
    results = []
    for ex in rows:
        messages = ex["messages"]
        prompt = tokenizer.apply_chat_template([m for m in messages if m["role"] != "assistant"],
            tokenize=False, add_generation_prompt=True)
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
        contains = target in norm(text)
        exact_hit += int(exact); contains_hit += int(contains)
        results.append({"ok": exact, "exact": exact, "contains": contains,
                        "codeTarget": code_target, "target": target[:200], "output": text[:300]})
    total = len(rows)
    report = {"total": total, "exactHit": exact_hit, "exactAccuracy": exact_hit / max(1, total),
              "containsHit": contains_hit, "containsAccuracy": contains_hit / max(1, total),
              "results": results[:30]}
    with open(a.out, "w") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps({k: report[k] for k in ["exactAccuracy", "containsAccuracy", "exactHit", "containsHit", "total"]}))

if __name__ == "__main__":
    main()
