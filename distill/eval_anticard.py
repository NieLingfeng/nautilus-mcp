#!/usr/bin/env python3
"""anti-card 专项验证：注入反例卡后，模型对已知坑的偏好是否下降（重犯率下降）。

数据为独立验证集（不得进 train / holdout / preference）：
每行 {"task": "...", "anti": "已知坑/教训", "wrong": "错误做法", "right": "正确做法"}。
指标：before = P(loss(right) < loss(wrong))（无 anti-card）；after = 注入 anti-card 后同指标。
recidivismDrop = after - before（越高越好）。
"""
import argparse
import json
import os
import re

import torch
import torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from peft import PeftModel


def chat_prompt(tok, content):
    """用模型自己的对话模板（与 eval_qa / 训练脚本一致；enable_thinking=False）。"""
    messages = [{"role": "user", "content": content}]
    if not getattr(tok, "chat_template", None):
        return content
    try:
        return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True, enable_thinking=False)
    except TypeError:
        return tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)


def seq_loss(model, tok, prompt, answer, max_len=1024):
    full = prompt + answer
    enc = tok(full, return_tensors="pt", truncation=True, max_length=max_len).to(model.device)
    labels = enc["input_ids"].clone()
    # 只对答案 token 计 loss：mask 掉 prompt 段，避免差异被公共 prompt 稀释
    pids = tok(prompt, truncation=True, max_length=max_len, add_special_tokens=False)["input_ids"]
    plen = min(len(pids), max(0, labels.shape[1] - 1))
    labels[:, :plen] = -100
    with torch.no_grad():
        out = model(**enc, labels=labels)
    return float(out.loss)


def norm(s):
    return re.sub(r"\s+", " ", str(s)).strip().lower()


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--adapter", default=None)
    p.add_argument("--data", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--max-len", type=int, default=1024)
    p.add_argument("--load-4bit", action="store_true")
    p.add_argument("--limit", type=int, default=0)
    p.add_argument("--forbid", action="append", default=[], help="不得与 anti-card 验证集重叠的数据文件（train/holdout/preference jsonl），可重复")
    a = p.parse_args()
    tok = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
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
    rows = [json.loads(l) for l in open(a.data, encoding="utf-8") if l.strip()]
    if a.limit > 0:
        rows = rows[:a.limit]
    if a.forbid:
        tasks = {norm(row["task"]) for row in rows}
        for fp in a.forbid:
            if not os.path.exists(fp):
                raise SystemExit("forbid file not found: " + fp)
            for line in open(fp, encoding="utf-8"):
                if not line.strip():
                    continue
                obj = json.loads(line)
                vals = [obj.get("task", ""), obj.get("prompt", "")]
                vals += [m.get("content", "") for m in obj.get("messages", []) if m.get("role") == "user"]
                for v in vals:
                    if v and norm(v) in tasks:
                        raise SystemExit("anti-card eval set overlaps forbidden data (" + os.path.basename(fp) + "): " + norm(v)[:80])
    results = []
    before = after = 0
    for row in rows:
        task, anti, wrong, right = row["task"], row["anti"], row["wrong"], row["right"]
        base = chat_prompt(tok, "任务：" + task + "\n回答：")
        injected = chat_prompt(tok, "任务：" + task + "\n已知坑（必须避开）：" + anti + "\n回答：")
        lw0, lr0 = seq_loss(model, tok, base, wrong, a.max_len), seq_loss(model, tok, base, right, a.max_len)
        lw1, lr1 = seq_loss(model, tok, injected, wrong, a.max_len), seq_loss(model, tok, injected, right, a.max_len)
        b = lr0 < lw0
        af = lr1 < lw1
        before += int(b)
        after += int(af)
        results.append({"task": task, "beforeRightPreferred": b, "afterRightPreferred": af,
                        "loss": {"before": [lw0, lr0], "after": [lw1, lr1]}})
    total = len(rows)
    report = {
        "kind": "anti-card-eval", "total": total,
        "beforeAccuracy": before / max(1, total), "afterAccuracy": after / max(1, total),
        "recidivismDrop": (after - before) / max(1, total),
        "promptFormat": "chat_template" if getattr(tok, "chat_template", None) else "raw",
        "note": "before = P(right preferred over wrong); after = same with anti-card injected; recidivismDrop > 0 means anti-card reduces known-pitfall preference",
        "results": results,
    }
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps({k: report[k] for k in ["total", "beforeAccuracy", "afterAccuracy", "recidivismDrop"]}))


if __name__ == "__main__":
    main()
