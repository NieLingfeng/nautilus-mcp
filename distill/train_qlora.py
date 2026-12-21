#!/usr/bin/env python3
"""QLoRA / LoRA 蒸馏学生模型（16GB 显存友好版，Qwen3-8B 4bit 示例（9B 级需先验证架构/显存））。

关键约束（见 distill/QLORA-9B.md）：
- 4bit NF4 + grad checkpointing + paged_adamw_8bit + bf16；默认 max_len=1024（先跑通再加到 2048）。
- 训练脚本**禁止读取** holdout.jsonl / eval.jsonl；只读 train.jsonl。
- 先跑 smoke run（1 epoch）产出 report.json，再谈调参；训练期间不要改代码。

示例（9B smoke）：
  python distill/train_qlora.py --model Qwen/Qwen3-8B --train distill-data/train.jsonl \
    --out out/qwen9b-smoke --epochs 1 --smoke --max-len 1024 --batch 1 --grad-accum 16
"""
import argparse
import hashlib
import json
import math
import os
import platform
import time

import torch
from datasets import load_dataset
from transformers import (
    AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig,
    DataCollatorForSeq2Seq, Trainer, TrainerCallback, TrainingArguments,
)
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training


class EmptyCudaCacheCallback(TrainerCallback):
    """After every optimizer step release unused cached CUDA blocks.

    On this Windows/WDDM 16GB 4060 Ti, PyTorch's caching allocator grows its reserved pool to the
    dedicated limit (reported 15.9/16.0GB) and then spills to shared system memory, making each
    34s step 3-5 minutes. The live tensors peak around 13.4GB, so dropping unused cached blocks
    after each step keeps headroom without changing the training math.
    """
    def on_step_end(self, args, state, control, **kwargs):
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
        return control


def parse():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--train", required=True, help="train.jsonl；禁止 holdout/eval")
    p.add_argument("--out", required=True)
    p.add_argument("--epochs", type=float, default=2)
    p.add_argument("--lr", type=float, default=1e-4)
    p.add_argument("--max-len", type=int, default=1024, help="先 1024 跑通，再试 2048")
    p.add_argument("--batch", type=int, default=1)
    p.add_argument("--grad-accum", type=int, default=16)
    p.add_argument("--r", type=int, default=16)
    p.add_argument("--alpha", type=int, default=32)
    p.add_argument("--max-steps", type=int, default=-1)
    p.add_argument("--no-4bit", action="store_true")
    p.add_argument("--allow-cpu", action="store_true")
    p.add_argument("--flash-attn", action="store_true", help="可装则用 flash_attention_2，否则 SDPA")
    p.add_argument("--optim", default="paged_adamw_8bit", choices=["paged_adamw_8bit", "adamw_torch"], help="4bit 默认 paged_adamw_8bit；失败可退 adamw_torch")
    p.add_argument("--smoke", action="store_true", help="smoke run：1 epoch、写 report.json")
    p.add_argument("--seed", type=int, default=42)
    return p.parse_args()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def guard_train_path(path):
    """禁止 holdout/eval；要求冻结的 train.jsonl + train.sha256 校验（防改名绕过/篡改）。"""
    base = os.path.basename(path).lower()
    if "holdout" in base or "eval" in base:
        raise SystemExit("refusing to train on holdout/eval-named file: " + path)
    if base != "train.jsonl":
        raise SystemExit("training data must be named train.jsonl (got " + base + ")")
    d = os.path.dirname(os.path.abspath(path))
    digest = sha256_file(path)
    for name, msg in (("holdout.sha256", "train file matches frozen holdout sha256"),):
        f = os.path.join(d, name)
        if os.path.exists(f):
            exp = open(f, encoding="utf-8").read().strip().split()[0].lower()
            if digest == exp:
                raise SystemExit("refusing: " + msg)
    train_sha = os.path.join(d, "train.sha256")
    if os.path.exists(train_sha):
        exp = open(train_sha, encoding="utf-8").read().strip().split()[0].lower()
        if digest != exp:
            raise SystemExit("train.sha256 mismatch: frozen train snapshot is tampered")


def pick_attn(flag):
    if flag:
        try:
            import flash_attn  # noqa: F401
            return "flash_attention_2"
        except Exception:
            print("[warn] flash_attn not available; falling back to sdpa", flush=True)
    return "sdpa"


def main():
    a = parse()
    guard_train_path(a.train)
    if a.smoke:
        a.epochs = 1
    tokenizer = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    use_cuda = torch.cuda.is_available()
    if not use_cuda and not a.allow_cpu:
        raise SystemExit("CUDA is required for 9B training (pass --allow-cpu only for tiny CPU smoke)")
    use_4bit = use_cuda and not a.no_4bit
    attn = pick_attn(a.flash_attn)
    kwargs = {"trust_remote_code": True, "attn_implementation": attn}
    if use_4bit:
        kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True,
            bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True,
            bnb_4bit_compute_dtype=torch.bfloat16,
        )
        kwargs["device_map"] = "auto"
    else:
        kwargs["torch_dtype"] = torch.bfloat16 if use_cuda else torch.float32
        kwargs["device_map"] = "auto" if use_cuda else None

    model = AutoModelForCausalLM.from_pretrained(a.model, **kwargs)
    if use_4bit:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})

    def format_example(ex):
        msgs = ex["messages"]
        prompt_msgs = msgs[:-1] if msgs and msgs[-1].get("role") == "assistant" else msgs
        kw = {}
        try:
            text = tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=False, enable_thinking=False)
            prompt = tokenizer.apply_chat_template(prompt_msgs, tokenize=False, add_generation_prompt=True, enable_thinking=False)
        except TypeError:
            text = tokenizer.apply_chat_template(msgs, tokenize=False, add_generation_prompt=False)
            prompt = tokenizer.apply_chat_template(prompt_msgs, tokenize=False, add_generation_prompt=True)
        return {"text": text, "prompt": prompt}

    data = load_dataset("json", data_files={"train": a.train}, split="train").map(format_example)

    def tokenize(ex):
        out = tokenizer(ex["text"], truncation=True, max_length=a.max_len, padding=False)
        prompt_ids = tokenizer(ex["prompt"], truncation=True, max_length=a.max_len, add_special_tokens=False)["input_ids"]
        labels = list(out["input_ids"])
        plen = min(len(prompt_ids), max(0, len(labels) - 1))
        for i in range(plen):
            labels[i] = -100
        out["labels"] = labels
        return out

    data = data.map(tokenize, remove_columns=data.column_names)
    train_rows = len(data)
    if train_rows == 0:
        raise SystemExit("train.jsonl is empty")
    if a.smoke and train_rows < 2 * a.grad_accum:
        raise SystemExit(f"smoke needs at least 2*grad_accum={2 * a.grad_accum} train rows (got {train_rows}) for >=2 optimizer steps; use more data or a smaller --grad-accum")

    lora = LoraConfig(
        r=a.r, lora_alpha=a.alpha, lora_dropout=0.05, bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora)
    model.config.use_cache = False

    args = TrainingArguments(
        output_dir=a.out,
        per_device_train_batch_size=a.batch,
        gradient_accumulation_steps=a.grad_accum,
        num_train_epochs=a.epochs,
        max_steps=a.max_steps,
        learning_rate=a.lr,
        lr_scheduler_type="cosine",
        warmup_steps=0 if a.smoke else 5,
        logging_steps=1,
        logging_first_step=True,
        save_strategy="no",
        eval_strategy="no",
        bf16=use_cuda,
        fp16=False,
        tf32=False,
        optim=a.optim if use_4bit else "adamw_torch",
        gradient_checkpointing=use_cuda,
        gradient_checkpointing_kwargs={"use_reentrant": False} if use_cuda else None,
        report_to=[],
        seed=a.seed,
        remove_unused_columns=True,
        dataloader_num_workers=0,
    )
    trainer = Trainer(
        model=model, args=args, train_dataset=data,
        data_collator=DataCollatorForSeq2Seq(tokenizer=tokenizer, padding=True, label_pad_token_id=-100),
        callbacks=[EmptyCudaCacheCallback()],
    )
    gpu_name = torch.cuda.get_device_name(0) if use_cuda else "cpu"
    mem_total = round(torch.cuda.get_device_properties(0).total_memory / (1024 ** 3), 2) if use_cuda else None
    start = time.time()
    torch.cuda.reset_peak_memory_stats() if use_cuda else None
    result = trainer.train()
    peak_mem = round(torch.cuda.max_memory_allocated() / (1024 ** 3), 2) if use_cuda else None
    if result.global_step <= 0:
        raise SystemExit("no optimizer step executed (steps=0); check train rows / grad_accum / max_steps")
    if not math.isfinite(float(result.training_loss)):
        raise SystemExit("training loss is not finite: " + str(result.training_loss))
    trainer.save_model(a.out)
    tokenizer.save_pretrained(a.out)
    loss_log = [h for h in getattr(trainer.state, "log_history", []) if "loss" in h]
    state_path = os.path.join(a.out, "trainer_state.json")
    if not loss_log and os.path.exists(state_path):
        try:
            state = json.load(open(state_path, encoding="utf-8"))
            loss_log = [h for h in state.get("log_history", []) if "loss" in h]
        except Exception:
            loss_log = []
    report = {
        "kind": "train_qlora",
        "smoke": bool(a.smoke),
        "model": a.model,
        "out": a.out,
        "steps": result.global_step,
        "epochs": a.epochs,
        "trainRows": train_rows,
        "trainLoss": result.training_loss,
        "lossLog": loss_log[-20:],
        "config": {
            "maxLen": a.max_len, "batch": a.batch, "gradAccum": a.grad_accum,
            "lr": a.lr, "r": a.r, "alpha": a.alpha, "seed": a.seed,
            "fourBit": use_4bit, "optim": args.optim, "bf16": use_cuda,
            "gradientCheckpointing": use_cuda, "attn": attn,
            "targetModules": sorted(lora.target_modules),
            "promptMasked": True, "collator": "DataCollatorForSeq2Seq",
            "warmupSteps": 0 if a.smoke else 5, "loggingSteps": 1,
        },
        "hardware": {"gpu": gpu_name, "vramTotalGB": mem_total, "peakAllocatedGB": peak_mem, "torch": torch.__version__, "cuda": torch.version.cuda, "platform": platform.platform()},
        "holdoutReadByTrainer": False,
        "promptMasked": True,
        "lossLogCount": len(loss_log),
        "trainSha256": sha256_file(a.train) if os.path.exists(a.train) else None,
        "seconds": round(time.time() - start, 1),
        "createdAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    with open(os.path.join(a.out, "report.json"), "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print(json.dumps({"out": a.out, "loss": result.training_loss, "steps": result.global_step, "peakGB": peak_mem, "report": os.path.join(a.out, "report.json")}))


if __name__ == "__main__":
    main()
