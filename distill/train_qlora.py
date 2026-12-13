#!/usr/bin/env python3
"""QLoRA / LoRA 蒸馏学生模型。

用法（16GB GPU）：
  python distill/train_qlora.py \
    --model Qwen/Qwen3.5-9B-Instruct \
    --train export/distill/train.jsonl \
    --eval export/distill/eval.jsonl \
    --out out/qwen9b-nautilus

CPU 冒烟测试：
  python distill/train_qlora.py --model HuggingFaceTB/SmolLM2-135M-Instruct \
    --train ... --out /tmp/out --max-steps 20 --no-4bit --max-len 512
"""
import argparse, json, os, time
import torch
from datasets import load_dataset
from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig, DataCollatorForLanguageModeling, Trainer, TrainingArguments
from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training

def parse():
    p = argparse.ArgumentParser()
    p.add_argument("--model", required=True)
    p.add_argument("--train", required=True)
    p.add_argument("--eval", default=None)
    p.add_argument("--out", required=True)
    p.add_argument("--epochs", type=float, default=2)
    p.add_argument("--lr", type=float, default=1e-4)
    p.add_argument("--max-len", type=int, default=2048)
    p.add_argument("--batch", type=int, default=1)
    p.add_argument("--grad-accum", type=int, default=16)
    p.add_argument("--r", type=int, default=16)
    p.add_argument("--alpha", type=int, default=32)
    p.add_argument("--max-steps", type=int, default=-1)
    p.add_argument("--no-4bit", action="store_true")
    p.add_argument("--seed", type=int, default=42)
    return p.parse_args()

def main():
    a = parse()
    tokenizer = AutoTokenizer.from_pretrained(a.model, trust_remote_code=True)
    if tokenizer.pad_token is None:
        tokenizer.pad_token = tokenizer.eos_token

    use_cuda = torch.cuda.is_available()
    use_4bit = use_cuda and not a.no_4bit
    kwargs = {"trust_remote_code": True}
    if use_4bit:
        kwargs["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4",
            bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.bfloat16,
        )
        kwargs["device_map"] = "auto"
    else:
        kwargs["torch_dtype"] = torch.float32 if not use_cuda else torch.float16
        kwargs["device_map"] = "auto" if use_cuda else None

    model = AutoModelForCausalLM.from_pretrained(a.model, **kwargs)
    if use_4bit:
        model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)

    def format_example(ex):
        text = tokenizer.apply_chat_template(ex["messages"], tokenize=False, add_generation_prompt=False)
        return {"text": text}

    data = load_dataset("json", data_files={"train": a.train}, split="train").map(format_example)
    eval_data = None
    if a.eval and os.path.exists(a.eval):
        eval_data = load_dataset("json", data_files={"eval": a.eval}, split="eval").map(format_example)

    def tokenize(ex):
        out = tokenizer(ex["text"], truncation=True, max_length=a.max_len, padding="max_length")
        out["labels"] = out["input_ids"].copy()
        return out

    data = data.map(tokenize, remove_columns=data.column_names)
    if eval_data is not None:
        eval_data = eval_data.map(tokenize, remove_columns=eval_data.column_names)

    lora = LoraConfig(
        r=a.r, lora_alpha=a.alpha, lora_dropout=0.05, bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora)

    args = TrainingArguments(
        output_dir=a.out,
        per_device_train_batch_size=a.batch,
        gradient_accumulation_steps=a.grad_accum,
        num_train_epochs=a.epochs,
        max_steps=a.max_steps,
        learning_rate=a.lr,
        lr_scheduler_type="cosine",
        warmup_steps=5,
        logging_steps=5,
        save_strategy="epoch",
        eval_strategy="epoch" if eval_data is not None else "no",
        bf16=use_cuda,
        fp16=False,
        optim="paged_adamw_8bit" if use_4bit else "adamw_torch",
        gradient_checkpointing=use_cuda,
        report_to=[],
        seed=a.seed,
    )
    trainer = Trainer(
        model=model, args=args, train_dataset=data, eval_dataset=eval_data,
        data_collator=DataCollatorForLanguageModeling(tokenizer, mlm=False),
    )
    start = time.time()
    result = trainer.train()
    trainer.save_model(a.out)
    tokenizer.save_pretrained(a.out)
    with open(os.path.join(a.out, "train-result.json"), "w") as f:
        json.dump({
            "model": a.model, "steps": result.global_step,
            "train_loss": result.training_loss,
            "epochs": a.epochs, "lr": a.lr, "max_len": a.max_len,
            "4bit": use_4bit, "seconds": round(time.time() - start, 1),
        }, f, indent=2)
    print(json.dumps({"out": a.out, "loss": result.training_loss, "steps": result.global_step}))

if __name__ == "__main__":
    main()
