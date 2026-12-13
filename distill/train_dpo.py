#!/usr/bin/env python3
"""极简 DPO：LoRA policy vs frozen base reference，CPU 可跑。"""
import argparse, json, math, torch, torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training

def parse():
    p=argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--data", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--steps", type=int, default=30)
    p.add_argument("--lr", type=float, default=5e-6)
    p.add_argument("--beta", type=float, default=0.2)
    p.add_argument("--max-len", type=int, default=256)
    p.add_argument("--r", type=int, default=8)
    return p.parse_args()

def logprob(model, tok, prompt, answer, max_len):
    text = prompt + "\n" + answer
    enc = tok(text, return_tensors="pt", truncation=True, max_length=max_len)
    ids = enc["input_ids"]
    labels = ids.clone()
    prompt_ids = tok(prompt + "\n", return_tensors="pt", truncation=True, max_length=max_len)["input_ids"]
    labels[:, :prompt_ids.shape[1]] = -100
    out = model(**enc, labels=labels)
    logits = out.logits[:, :-1]
    target = ids[:, 1:]
    mask = labels[:, 1:] != -100
    logp = F.log_softmax(logits, dim=-1).gather(-1, target.unsqueeze(-1)).squeeze(-1)
    return (logp * mask).sum() / mask.sum().clamp(min=1)

def main():
    a=parse()
    tok=AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    if tok.pad_token is None: tok.pad_token=tok.eos_token
    base=AutoModelForCausalLM.from_pretrained(a.model, torch_dtype=torch.float32, trust_remote_code=True)
    base.eval()
    for p in base.parameters(): p.requires_grad=False
    policy=get_peft_model(base, LoraConfig(r=a.r, lora_alpha=16, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
        target_modules=["q_proj","k_proj","v_proj","o_proj","gate_proj","up_proj","down_proj"]))
    rows=[json.loads(l) for l in open(a.data) if l.strip()]
    opt=torch.optim.AdamW([p for p in policy.parameters() if p.requires_grad], lr=a.lr)
    policy.eval()
    refs=[]
    with torch.no_grad(), policy.disable_adapter():
        for row in rows:
            refs.append((logprob(policy, tok, row["prompt"], row["chosen"], a.max_len),
                         logprob(policy, tok, row["prompt"], row["rejected"], a.max_len)))
    policy.train()
    for step in range(a.steps):
        idx=step % len(rows)
        row=rows[idx]
        lp_c=logprob(policy, tok, row["prompt"], row["chosen"], a.max_len)
        lp_r=logprob(policy, tok, row["prompt"], row["rejected"], a.max_len)
        ref_c, ref_r = refs[idx]
        margin=(lp_c-lp_r)-(ref_c-ref_r)
        loss=-F.logsigmoid(a.beta*margin)
        opt.zero_grad(); loss.backward(); opt.step()
        if step % 5 == 0 or step == a.steps-1:
            print(json.dumps({"step":step,"loss":float(loss.detach()),"margin":float(margin.detach())}))
    policy.save_pretrained(a.out)
    tok.save_pretrained(a.out)
    print(json.dumps({"out":a.out,"steps":a.steps}))

if __name__=="__main__": main()
