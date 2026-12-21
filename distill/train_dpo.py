#!/usr/bin/env python3
"""DPO（LoRA policy vs 同权重参考模型）。参考模型 = 关闭 adapter 的同一份模型，不再加载第二个 9B。

要点（见 distill/QLORA-9B.md）：
- beta 从 0.1 起小步试；先用 preference smoke 集跑通管线，不宣称效果。
- 4bit NF4 + LoRA；reference logprob 在 policy.disable_adapter() 下用 no_grad 计算（显存几乎不翻倍）。
- 训练/DPO 数据禁止使用 holdout/eval 冻结文件；输出 report.json。
"""
import argparse
import hashlib
import json
import os
import time

import torch
import torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training


def parse():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--data", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--steps", type=int, default=30)
    p.add_argument("--lr", type=float, default=5e-6)
    p.add_argument("--beta", type=float, default=0.1, help="从 0.1 起小步试")
    p.add_argument("--max-len", type=int, default=1024)
    p.add_argument("--r", type=int, default=16)
    p.add_argument("--grad-accum", type=int, default=4)
    p.add_argument("--no-4bit", action="store_true")
    p.add_argument("--allow-cpu", action="store_true")
    p.add_argument("--smoke", action="store_true", help="smoke：写 report.json，标注 pipeline smoke test")
    p.add_argument("--seed", type=int, default=42)
    return p.parse_args()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def guard_data_path(path):
    """DPO 只接受 preference.jsonl；拒绝 holdout/eval 命名，并与冻结 sha 比对防改名绕过。"""
    base = os.path.basename(path).lower()
    if "holdout" in base or "eval" in base:
        raise SystemExit("refusing DPO on holdout/eval-named file: " + path)
    if base != "preference.jsonl":
        raise SystemExit("DPO data must be named preference.jsonl (got " + base + ")")
    d = os.path.dirname(os.path.abspath(path))
    digest = sha256_file(path)
    hold = os.path.join(d, "holdout.sha256")
    if os.path.exists(hold):
        if digest == open(hold, encoding="utf-8").read().strip().split()[0].lower():
            raise SystemExit("refusing: DPO data matches frozen holdout sha256")
    pref = os.path.join(d, "preference.sha256")
    if os.path.exists(pref):
        exp = open(pref, encoding="utf-8").read().strip().split()[0].lower()
        if digest != exp:
            raise SystemExit("preference.sha256 mismatch: frozen preference snapshot is tampered")


def format_prompt(tok, prompt):
    """与训练/eval 一致的 chat template，并关掉 Qwen3 思考模式。"""
    try:
        return tok.apply_chat_template([{"role": "user", "content": prompt}], tokenize=False, add_generation_prompt=True, enable_thinking=False)
    except TypeError:
        try:
            return tok.apply_chat_template([{"role": "user", "content": prompt}], tokenize=False, add_generation_prompt=True)
        except Exception:
            return prompt + "\n"
    except Exception:
        return prompt + "\n"


def logprob(model, tok, prompt, answer, max_len):
    """标准 DPO 的序列 logprob 和：分别编码 prompt/answer 后拼接，避免 BPE 边界错位；只对答案 token 计分。
    返回 None 表示答案段被 max_len 截空（该对跳过并计数）。"""
    p = tok(prompt + "\n", add_special_tokens=False)["input_ids"] if prompt else []
    a = tok(answer, add_special_tokens=False)["input_ids"]
    ids = (p + a)[:max_len]
    plen = min(len(p), len(ids))
    if len(ids) - plen < 1:
        return None
    input_ids = torch.tensor([ids], device=model.device)
    out = model(input_ids=input_ids, attention_mask=torch.ones_like(input_ids), use_cache=False)
    logits = out.logits[0, :-1].float()
    target = torch.tensor(ids[1:], device=model.device)
    mask = torch.zeros(len(ids) - 1, dtype=torch.bool, device=model.device)
    mask[max(0, plen - 1):] = True
    logp = F.log_softmax(logits, dim=-1).gather(-1, target.unsqueeze(-1)).squeeze(-1)
    return (logp * mask).sum()


def main():
    a = parse()
    guard_data_path(a.data)
    if a.steps <= 0:
        raise SystemExit("--steps must be > 0")
    if a.smoke and a.steps > 8:
        a.steps = 8
    rows = [json.loads(line) for line in open(a.data, encoding="utf-8") if line.strip()]
    if not rows:
        raise SystemExit("empty DPO data: " + a.data)
    torch.manual_seed(a.seed)
    use_cuda = torch.cuda.is_available()
    if not use_cuda and not a.allow_cpu:
        raise SystemExit("CUDA required for 9B DPO (pass --allow-cpu only for tiny smoke)")
    tok = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token
    use_4bit = use_cuda and not a.no_4bit
    kwargs = {"trust_remote_code": True}
    if use_4bit:
        kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.bfloat16,
        )
        kwargs["device_map"] = "auto"
    else:
        kwargs["torch_dtype"] = torch.bfloat16 if use_cuda else torch.float32
        kwargs["device_map"] = "auto" if use_cuda else None
    model = AutoModelForCausalLM.from_pretrained(a.model, **kwargs)
    if use_4bit:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
    policy = get_peft_model(model, LoraConfig(
        r=a.r, lora_alpha=32, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    ))
    policy.config.use_cache = False
    opt = torch.optim.AdamW([p for p in policy.parameters() if p.requires_grad], lr=a.lr)
    policy.eval()
    items = []
    skipped = 0
    with torch.no_grad(), policy.disable_adapter():
        for row in rows:
            ptxt = format_prompt(tok, row["prompt"])
            rc = logprob(policy, tok, ptxt, row["chosen"], a.max_len)
            rr = logprob(policy, tok, ptxt, row["rejected"], a.max_len)
            if rc is None or rr is None:
                skipped += 1
                continue
            items.append((row, ptxt, float(rc), float(rr)))
    if not items:
        raise SystemExit("all preference pairs truncated to empty answers; lower prompt length or raise --max-len")
    rows = [it[0] for it in items]
    policy.train()
    losses = []
    start = time.time()
    torch.cuda.reset_peak_memory_stats() if use_cuda else None
    opt.zero_grad(set_to_none=True)
    for step in range(a.steps):
        row, ptxt, ref_c, ref_r = items[step % len(items)]
        lp_c = logprob(policy, tok, ptxt, row["chosen"], a.max_len)
        lp_r = logprob(policy, tok, ptxt, row["rejected"], a.max_len)
        margin = (lp_c - lp_r) - (ref_c - ref_r)
        group_start = (step // a.grad_accum) * a.grad_accum
        group_size = min(a.grad_accum, a.steps - group_start)
        loss = -F.logsigmoid(a.beta * margin) / group_size
        loss.backward()
        if (step + 1) % a.grad_accum == 0 or step == a.steps - 1:
            opt.step()
            opt.zero_grad(set_to_none=True)
        losses.append(float(loss.detach()) * group_size)
        if step % 5 == 0 or step == a.steps - 1:
            print(json.dumps({"step": step, "loss": float(loss.detach()) * group_size, "margin": float(margin.detach())}), flush=True)
    policy.save_pretrained(a.out)
    tok.save_pretrained(a.out)
    peak_mem = round(torch.cuda.max_memory_allocated() / (1024 ** 3), 2) if use_cuda else None
    report = {
        "kind": "train_dpo",
        "smoke": bool(a.smoke),
        "note": "pipeline smoke test unless evaluated on a real held-out preference set; do not claim effect from smoke",
        "model": a.model, "data": a.data, "out": a.out,
        "steps": a.steps, "lr": a.lr, "beta": a.beta, "maxLen": a.max_len, "r": a.r,
        "gradAccum": a.grad_accum, "pairs": len(rows),
        "skippedPairs": skipped, "logprobMode": "sum",
        "chatTemplate": True, "enableThinking": False,
        "optimizer": "torch.optim.AdamW",
        "referenceMode": "same-model adapter-disabled (no second 9B loaded)",
        "fourBit": use_4bit,
        "holdoutReadByTrainer": False,
        "hardware": {
            "gpu": torch.cuda.get_device_name(0) if use_cuda else "cpu",
            "vramTotalGB": round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2) if use_cuda else None,
            "peakAllocatedGB": peak_mem,
            "torch": torch.__version__, "cuda": torch.version.cuda,
        },
        "dataSha256": sha256_file(a.data),
        "lossStart": losses[0] if losses else None, "lossEnd": losses[-1] if losses else None,
        "seconds": round(time.time() - start, 1),
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    with open(os.path.join(a.out, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps({"out": a.out, "steps": a.steps, "report": os.path.join(a.out, "report.json")}))


if __name__ == "__main__":
    main()
