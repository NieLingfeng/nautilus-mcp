# Changelog

## 0.12.0

- **Nautilus LoRA Studio** (new `lora-studio/`, `nautilus-lora` bin): local-only bilingual web workbench around `distill/train_qlora.py`. Model library discovery (local dirs, HF cache, LM Studio, Ollama), model inspector, dataset inspector, dataset builder (JSONL or `user ||| assistant`, auto `train.sha256`), 5 built-in + custom presets, extra CLI args, command preview/copy, preflight, queue with auto-start, run labels, load/compare/delete runs, downloadable log/report, open-output-folder, strict-eval integration, OOM-safe setting, env/GPU/disk badges, shortcuts.
- **i18n**: 简体中文 / English / 日本語 / Español (with `?lang=` + localStorage; main UI translated).
- **Bilingual docs**: `README.md` ↔ `README.en.md`, `docs/LORA-STUDIO.md` ↔ `docs/LORA-STUDIO.en.md`, `lora-studio/README.md` ↔ `README.en.md`, release notes in English + `RELEASE_NOTES-v0.12.0.zh-CN.md`.
- **Integration**: `bin/nautilus-lora.js`; `package.json` bin/files/scripts; `nautilus-http` `/lora` 302 and panel header「LoRA Studio ↗」; docs/LORA-STUDIO.md; test/lora-studio.test.js.
- New buttons: 23 persistent + 3 dataset-builder + 2 per-run action buttons.
- UI/UX: new dark workbench layout, 4-language selector, preview panels, modals, toasts; robust tqdm parser excludes `Loading weights:` false positives.
- Tests: 96/96 (93 existing + 3 LoRA Studio tests); real browser + real 1-step GPU training + queue A→B + strict-eval limit=1 paths checked. No change to 9B eval conclusions (still no positive effect).


## 0.11.0-rc.13

- `train_qlora.py` now includes `EmptyCudaCacheCallback` (`torch.cuda.empty_cache()` after each optimizer step), merged from the 1024-row run workaround for Windows/WDDM 16GB 4060 Ti: without it the PyTorch caching allocator reserved ~15.9GB and spilled to shared memory (3–5 min/step); with it, 64 steps ran 16–17s/it.
- 1024-row QLoRA smoke: GSM8K train 1024 (MIT, frozen sha ba21a2c9…), 4bit NF4, max_len 1024, b1, ga16, 1 epoch = 64 steps; trainLoss 0.4327, 1127s, peakAllocatedGB 14.66; report.json + adapter written. Tests 93/93.

## 0.11.0-rc.12

- Claude Code adapter P0 fix (云龙 real E2E): `bin/nautilus-wake.js` `runClaude` uses `shell:false` + `resolveClaudeBin` (auto-resolve real `claude.exe` next to npm shim) so multi-line wake prompts are not truncated by cmd; real session E2E PASS (SessionStart hook register → @all → lease → claude --bg --resume → group_read → group_post → ack done). Docs updated.
- F-W4: wake prompt now contains only a ≤160-char summary; full text is read via group_read (reduces duplicated context); docs updated.
- eval script non-blocking fixes (lead): `eval_anticard.py` uses chat template + enable_thinking=False (report adds promptFormat); `eval_qa.py` returns all results (resultsTotal/resultsTruncated:false).
- Docs: COLLAB-WAKE updated with DSH bridge live-host PASS and boundaries.
- Tests 93/93.

## 0.11.0-rc.11

- Stale-ack P1 fix: wake_next lease now returns one-time `leaseToken` + `attempt`; `wake_ack` requires both and atomically checks token + attempt + lease_until>now (old attempt ack rejected without harming the new lease); CLI passes token/attempt.
- failed retry backoff: `next_attempt_at` column (default base 15s, ×2, cap 5min; `retryBackoffMs` override) — failed jobs are not re-leased until due; maxAttempts→dead; wakeStatus reports delayedPending.
- docs: UPDATE control chars cleaned, stale counts fixed, wake file list added; tests 93/93 (new stale-ack + backoff tests).

## 0.11.0-rc.10

- Wake review P1/P2 fixes: MCP/HTTP/CLI now share the same collab DB default (`<db*>-collab.db`; root mode `root/nautilus-collab.db`; `NAUTILUS_COLLAB_DB` override) — HTTP/MCP see each other's agents/wake jobs; lease expiry beyond maxAttempts becomes dead (no infinite re-lease); ackWake requires a current valid lease and terminal states are immutable; pending/expired/stale ack returns ok:false.
- New regression tests: HTTP↔MCP shared collab DB, ack lease guards, lease maxAttempts→dead; tests 91/91.

## 0.11.0-rc.9

- Collab wake (from 墨龙/team consensus): messages gain monotonic rowid seq + role/agent; new collab_agents, collab_cursors, wake_jobs (UNIQUE(namespace,room,seq,target_agent), lease/attempts/lease_until); @all (user) / 【协作邀请】 enqueue idle/offline agents only; running/pending kept as unread; sender excluded.
- New MCP tools: collab_register, wake_next, wake_ack, wake_status (tool profiles: default=23/full=32/lean=6); group_read supports agent cursor/afterSeq; group_post accepts agent.
- New HTTP: /collab/register, /collab/wake/next (waitMs long-poll, 0–25s SQLite only), /collab/wake/ack, /collab/wake/status; new CLI bin/nautilus-wake.js (file/command/claude-code/print adapters) and bin/nautilus-collab-hook.js; docs/COLLAB-WAKE.md.
- Tests 88/88 (new 8 wake tests: seq, enqueue filter, invite, cursor, lease/redeliver/dead, HTTP long-poll, CLI file adapter, MCP e2e).

## 0.11.0-rc.8

- DPO smoke P0 fixes from 墨龙 real GPU run: `train_dpo.py` `logprob` uses `out.logits[0, :-1].float()` so gather dims match (was 3D logits vs 2D index → RuntimeError); all text reads/writes in train_dpo/train_qlora/eval_qa/eval_anticard specify UTF-8 (Windows GBK default broke Chinese preference JSONL).
- 9B smoke evidence (local Qwen/Qwen3.5-9B, USE_HUB_KERNELS=NO): QLoRA 3 steps, loss 2.233→1.094, trainLoss 1.616, peak 13.4GB; DPO 8 steps, 0.693→0.598, peak 11.68GB; both report.json complete; smoke only.
- Tests 80/80.

## 0.11.0-rc.7

- Final doc/P2 cleanup from rc.6 review: fix QLORA-9B.md warning line (Qwen/Qwen3.5-9B is the VLM/hybrid one; Qwen/Qwen3-8B remains dense default; 404 list correct); exports.js closes store/journal connections in finally (sync export handles do not accumulate); jobs.js treats non-zero worker exit without error event as failed.
- Code behavior otherwise identical to rc.6; tests 80/80.

## 0.11.0-rc.6

- Clean packaging: package.json adds `files` whitelist (bin/distill/docs/examples/src/test + top docs) so review dirs (gt-review, lead-review, review_yunlong, v4-distill-review) and GT-TEST-RERUN.txt never enter tgz; `npm test` uses `node --test test`.
- Test count corrected: clean package has **80/80** (source-tree 81 included reviewer gt-review/gt-lag-test.mjs, not a package test); TEST-RESULT regenerated from `node --test test`.
- No behavior change relative to rc.5.

## 0.11.0-rc.5

- Runtime P0 fixes from 墨龙/subagent audit: `train_qlora.py` report `targetModules` uses sorted list (was PEFT set → JSON TypeError); smoke warmup=0, logging_steps=1, `lossLog` from `trainer.state.log_history`, validate train rows ≥2*grad_accum and steps>0/finite loss; `eval_qa.py` passes `enable_thinking=False` (fallback TypeError) and default `--max-new 64`, creates out dir, empty-target contains guard.
- Prompt mask now effective: `DataCollatorForSeq2Seq` preserves assistant-only labels (previously DataCollatorForLM rebuilt labels); padding dynamic; `--optim` option.
- DPO: prompt/answer separate tokenization + concatenation, standard sum logprob in fp32 (no labels/extra CE), chat template + enable_thinking=False, gradient accumulation tail normalized, `--steps<=0` guard, smoke cap 8 steps, peak VRAM & skippedPairs in report.
- Model default corrected to dense **Qwen/Qwen3-8B**; Qwen/Qwen3.5-9B documented as VLM/hybrid (Qwen3_5ForConditionalGeneration, linear_attn) — not a default smoke model; VRAM math updated (static ~8.6GB, peak ~11–13GB for 8B).
- Docs updated; tests 80/80.

## 0.11.0-rc.4

- Residual concurrency hardening from Yunlong review: same-text concurrent save falls back to duplicate on UNIQUE/race; write loops retry locked/busy with bounded backoff; ProtocolStore salt init uses INSERT OR IGNORE + re-select (multi-process secret init safe).
- New regression tests: 4-process same-text save, 4-process protocol salt init; tests 80/80.

## 0.11.0-rc.3

- P1 gate hardening from lead static review: trainers require exact train.jsonl/preference.jsonl, reject any name containing holdout/eval, verify train.sha256/preference.sha256 and reject files matching holdout sha; eval_qa is fail-closed across holdout.sha256 + holdout.meta.json + manifest.json; eval_anticard masks prompt tokens (answer-only loss) and supports --forbid overlap check.
- Mixed-evidence cards: any evidence hit in holdout puts card into holdout (not train/preference).
- train_qlora masks prompt tokens (assistant-only loss) and writes promptMasked/trainSha256 to report; DPO report adds holdoutReadByTrainer/hardware/dataSha256.
- docs updated; tests 79/79.

## 0.11.0-rc.2

- P0 concurrency fixes: shared `sqlite-open.js` (busy_timeout first, WAL with locked/busy retry) used by sqlite-store/journal/collab/protocol/rekey; export worker closes parentPort so jobs settle; cold-start stress 15×4 processes 0 failures; 24 concurrent async exports 24/24 done.
- P0 distill gate fix: `buildPreferenceSet` excludes holdout cards (via `holdout.meta.json` holdoutCardIds/holdoutSessions) so DPO cannot train on frozen holdout; new test.
- Model names verified: use **Qwen/Qwen3.5-9B** (fallback Qwen/Qwen3-8B); remove 404 names (Qwen/Qwen3-9B, Qwen3.5-9B-Instruct); docs add HF mirror note.
- Docs: README test count 79/79; ACCEPTANCE job status includes cancelled; tests 79/79 (added cold-start loop + concurrent async export regression).

## 0.11.0-rc.1

- async export jobs: `memory_export` / `journal_export` accept `async:true` → returns `jobId`; new MCP tools `job_status` / `job_list`; HTTP `POST /memory/export?async=1`, `/journal/export?async=1`, `GET /jobs`, `GET /jobs/:id`; worker_threads (concurrency 2, progress 0–1); sync path retained for compatibility.
- SQLite concurrency: `PRAGMA busy_timeout=5000` + 4-process × 25-write test (WAL).
- distill: holdout freeze (`holdout.jsonl` + `holdout.sha256` + `holdout.meta.json`, manifest hash); trainers refuse holdout/eval; eval verifies hash.
- Qwen3.5-9B QLoRA/DPO guardrails: max_len 1024 first, NF4/grad-checkpoint/paged-adamw-8bit/bf16, SDPA/FA fallback, DPO reference = same model with adapter disabled, beta 0.1, smoke report.json; anti-card eval script.
- tools: full=28, default=19, lean=6; tests 79/79.

## 0.10.1

- acceptance criteria (`docs/ACCEPTANCE.md`)
- gap tests: legacy v1 decrypt, default profile=17, rekey v2
- errata: 135M holdout 0/10, DPO pipeline smoke test

## 0.10.0

- protocol v2: per-namespace key + AAD (`nautilus:v2:<namespace>:<id>`) + random nonce + rekey as full re-encryption
- card provenance (`cardAuthor=template`, reject claude/unknown)
- MCP tool profiles lean/default/full; hard governor (`--enforce-governor`) with 429/isError
- docs: holdout caveat up front, DPO marked pipeline smoke test, security/concurrency boundaries

## 0.8.1

- 安装包端到端复现：7-file export + distill --preference + replay

## 0.7.0

- Experience Distillation pipeline: `nautilus-distill`, QLoRA train/eval scripts
- method/anti cards + path replay (`nautilus-replay`)
- Claude Code PostToolUse journal hook (`nautilus-claude-hook`)
- unified 7-file export with `report.json`, safety/provenance filtering
- 58/58 tests; 135M CPU smoke experiments (fact 0→50%, behavior holdout 12/12)

## 0.5.0

- 决策日志 `journal_log/list/export` + `trajectories.jsonl` / `agent-sft.jsonl`
- `policy_check`：测试通过/预算超限即停；<12 模块有规则时禁止委派
- 协议正文 AES-256-GCM 加密 + `nautilus-rekey` 主密码轮换
- 协议审批与审计（request/decide/read）
- Web 面板：记忆搜索/编辑/删除、协议审批、群聊、governor、训练导出
- MCP 工具 27 个；HTTP API 20+；SQLite/WAL + namespace 隔离
- 从 DSH 插件迁移记忆与决策日志
- MCP 端到端示例、框架示例（Claude Code/Cursor/LangGraph/OpenAI Agents）
- 测试 51/51

## 0.4.0

- `policy_check`（完成即停/委派闸门）

## 0.3.1

- `nautilus-rekey` 主密码轮换/明文一键加密

## 0.3.0

- 协议正文 AES-256-GCM 加密

## 0.2.0

- SQLite/WAL、namespace、HTTP API、Web 面板、v0.2.0 发布包

## 0.1.0

- 核心 MemoryStore + MCP stdio server + 导入/配置 CLI
