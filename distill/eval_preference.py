#!/usr/bin/env python3
"""评测模型对 method(正例) vs anti(反例) 的偏好：chosen loss < rejected loss 记为正确。"""
import argparse, json, torch, torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import PeftModel

def seq_loss(model, tok, prompt, answer):
    text = prompt + "\n" + answer
    enc = tok(text, return_tensors="pt", truncation=True, max_length=256).to(model.device)
    labels = enc["input_ids"].clone()
    with torch.no_grad():
        out = model(**enc, labels=labels)
    return float(out.loss)

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--adapter", default=None)
    p.add_argument("--data", required=True)
    p.add_argument("--out", required=True)
    a = p.parse_args()
    tok = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    model = AutoModelForCausalLM.from_pretrained(a.model, torch_dtype=torch.float32, trust_remote_code=True)
    if a.adapter:
        model = PeftModel.from_pretrained(model, a.adapter)
    model.eval()
    rows = [json.loads(l) for l in open(a.data) if l.strip()]
    correct = 0
    results = []
    for r in rows:
        lc = seq_loss(model, tok, r["prompt"], r["chosen"])
        lr = seq_loss(model, tok, r["prompt"], r["rejected"])
        ok = lc < lr
        correct += int(ok)
        results.append({"ok": ok, "chosenLoss": lc, "rejectedLoss": lr, "task": r.get("meta", {}).get("task", "")})
    report = {"total": len(rows), "correct": correct, "accuracy": correct / max(1, len(rows)), "results": results}
    json.dump(report, open(a.out, "w"), ensure_ascii=False, indent=2)
    print(json.dumps({"accuracy": report["accuracy"], "correct": correct, "total": len(rows)}))

if __name__ == "__main__":
    main()
