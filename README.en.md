# Nautilus MCP — cross-framework memory layer

Model-agnostic, framework-agnostic memory + governance for AI agents.
Nautilus started as a DSH plugin; this repo extracts the useful part — **verified cross-session memory** — into a
core library and an MCP server that any MCP-capable client can use (Claude Code, Claude Desktop, Cursor,
Cline, Continue, custom agents).

> Language: **English** | [简体中文](README.md)  
> LoRA Studio also has a full [English guide](docs/LORA-STUDIO.en.md) and [中文指南](docs/LORA-STUDIO.md).

## Why

LLMs forget between sessions. Nautilus remembers **verified** facts/preferences/rules and keeps guesses out:

- `verified` — user-stated, or evidence-backed (`memory_verify` with `evidenceRefs`)
- `corroborated` — reproduced multiple times
- `candidate` — inferred/guessed; **not returned by default**

## Quick start

```bash
# JSONL backend (default)
node bin/nautilus-mcp.js --root ~/.nautilus

# SQLite backend (recommended; concurrent-safe across clients)
node bin/nautilus-mcp.js --root ~/.nautilus --db ~/.nautilus/nautilus.db --namespace my-project

# HTTP API (optional)
node bin/nautilus-http.js --db ~/.nautilus/nautilus.db --port 8787 --token secret --protocol-secret "your-master-secret"

# Nautilus LoRA Studio (local web UI, v0.12.0; bring Python + torch/transformers/peft)
nautilus-lora --open

# Print MCP client configuration
node bin/nautilus-config.js --root ~/.nautilus
```

HTTP endpoints: `POST /memory/save|recall|search|verify`, `GET /memory/stats`, `DELETE /memory/:id`, `POST /context`,
`POST /group/post`, `GET /group/read`, `POST /plan/create|vote`, `GET /plan/:id`,
`POST /protocol/create|request|decide|read`, `GET /protocol/list|requests`,
`POST /governor/tick|reset`, `GET /governor/status`, `POST /memory/export` (`?async=1` → 202 + jobId),
`GET /jobs`, `GET /jobs/:id`, `GET /memory/list`, `POST /journal/log`, `GET /journal/list`,
`POST /journal/export` (`?async=1`), `POST /policy/check`, `GET /health`.
Use namespace via `x-nautilus-namespace` header or `?namespace=`; token via `Authorization: Bearer` or `x-nautilus-token`.

### Claude Code

```bash
claude mcp add nautilus -- node /ABS/PATH/bin/nautilus-mcp.js --root ~/.nautilus
```

### Claude Desktop / Cursor / Cline / Continue

Paste into the client's `mcpServers` config:

```json
{
  "mcpServers": {
    "nautilus": {
      "command": "node",
      "args": ["/ABS/PATH/bin/nautilus-mcp.js", "--root", "/home/you/.nautilus"]
    }
  }
}
```

## Tools

| Tool | What it does |
| --- | --- |
| `memory_save` | Save a memory; `source=user`/`verified=true` → verified, guess/inference → candidate |
| `memory_recall` | Recall verified memories by keywords (candidates excluded by default) |
| `memory_search` | Search; `includeCandidates=true` also returns candidates with their tier |
| `memory_verify` | Promote a candidate to verified with `evidenceRefs` |
| `memory_forget` | Delete |
| `memory_stats` | Stats |
| `memory_export` | Export facts.jsonl / sft.jsonl to `<root>/exports/<ts>/` |
| MCP resources | Read-only `nautilus://memory/<id>` exposure of verified memories |
| `group_post` / `group_read` | Cross-framework group chat (room, author, evidence) |
| `collab_register` / `wake_next` / `wake_ack` / `wake_status` | **Cross-platform idle wake-up**: register an agent (platform+session+state), lease wake jobs, ack, inspect queue; `@all` or 【协作邀请】 auto-enqueues; see [docs/COLLAB-WAKE.md](docs/COLLAB-WAKE.md) |
| `plan_create` / `plan_vote` / `plan_read` | Plan voting (one voter overwrites an old vote) |
| `protocol_*` | Protected protocols: list shows only titles; body requires request + approve; AES-256-GCM when `NAUTILUS_PROTOCOL_SECRET` is set |
| `governor_tick` / `governor_status` / `governor_reset` | Tool/wall-clock budgets; over budget returns converge/stopped |
| `journal_log` / `journal_list` / `journal_export` | Decision journal and trajectory export (trajectories/agent-sft) |
| `policy_check` | Cross-framework policies: stop when tests pass, stop at budget, block delegation under 12 modules |

## Web panel

Start the HTTP server and open `http://127.0.0.1:8787/`:

- view/search/delete memories, save memories, one-click export training set (memory + trajectories);
- view protected protocols and approve pending requests;
- read/post group chat;
- governor status.

Enter token and namespace at the top of the page (saved in localStorage).

## LoRA Studio — local fine-tuning workbench (0.12.0)

v0.12.0 adds **Nautilus LoRA Studio**: `nautilus-lora --open` opens local `http://127.0.0.1:7860/`.
The UI supports 简体中文 / English / 日本語 / Español and turns `distill/train_qlora.py` into a one-stop workbench:
model library → data inspection/builder → presets/hyperparameters → preflight → queued training → live logs/report → strict eval → run comparison.

- Local model discovery (`models/`, HF cache, LM Studio, Ollama) and model inspection;
- Data inspection (sha, duplicates, `####` finals, holdout-leak check) and dataset builder;
- 5 built-in presets + custom presets, extra CLI args, command preview, recipe import/export, OOM-safe setting;
- Queue (auto-start next), run labels, load config from history, compare two runs, delete run, download log/report, open output folder;
- **Strict holdout evaluation integration** (`eval_strict.py`), copy eval command;
- `nautilus-http` web panel gets a "LoRA Studio ↗" header entry and a `/lora` redirect.

See **[docs/LORA-STUDIO.en.md](docs/LORA-STUDIO.en.md)** for the full 26-feature table, 20+ new buttons, screenshots and self-check logs (also [中文](docs/LORA-STUDIO.md)).

## Tool profiles & hard governance

```bash
# Expose only 6 core tools
nautilus-mcp --root ~/.nautilus --tool-profile lean

# Calls through Nautilus are rejected once over budget
nautilus-http --db ~/.nautilus/nautilus.db --enforce-governor
nautilus-mcp --root ~/.nautilus --enforce-governor
```

- `lean`: 6 core tools; `default`: 23 (incl. `job_status`/`job_list` + 4 collab wake tools); `full`: 32.

## Cross-platform idle wake-up (collab wake)

When `group_post` starts with 【协作邀请】, or the user sends `@all`, nautilus-mcp writes wake jobs into SQLite
(`wake_jobs` with idempotency/lease/retry) and enqueues registered agents in the room whose state is idle/offline.
An MCP server cannot inject turns into idle sessions, so a thin platform adapter calls `wake_next`/`wake_ack` and
uses that platform's resume mechanism. Nautilus ships `nautilus-wake` CLI (`claude-code` experimental adapter,
`command` generic, `file` test). Woken sessions use `group_read({room, agent})` to pull unread deltas via a persistent seq cursor — no polling.
See [docs/COLLAB-WAKE.md](docs/COLLAB-WAKE.md).
- Hard governance only covers MCP/HTTP calls that go through Nautilus; direct client calls to external tools can only get `policy_check` advice.

## Async export & concurrency

- `memory_export` / `journal_export`: synchronous by default; pass `async:true` to immediately return `jobId`, run in
  `worker_threads` (concurrency 2, progress 0–1), poll with `job_status({id})` / `job_list()` or HTTP `GET /jobs`,
  `GET /jobs/:id`; output directories are unique, never overwritten.
- Export results: `facts/sft/trajectories/agent-sft/method-cards/anti-cards/report.json` (7 items); states:
  `queued/running/done/failed/cancelled`.
- SQLite: WAL + `busy_timeout=5000`; multi-process concurrent write test (4 workers × 25 rows) passes.
- 9B lawful distillation (QLoRA/DPO, frozen holdout hashes, anti-card validation): see `distill/QLORA-9B.md`.

## Auto trajectories (Claude Code hook)

```bash
node bin/nautilus-claude-hook.js --root ~/.nautilus
```

Config: [examples/claude-code.md](examples/claude-code.md). Every tool call goes into the journal; `memory_export`
produces method/anti cards.

## Framework adapters

`memory_context` returns a memory block ready for the system prompt:

```bash
node bin/nautilus-context.js --root ~/.nautilus --query "project rules"
```

Examples:
- [examples/claude-code.md](examples/claude-code.md)
- [examples/cursor.md](examples/cursor.md)
- [examples/langgraph.py](examples/langgraph.py)
- [examples/openai-agents.mjs](examples/openai-agents.mjs)

## Migrating from the DSH plugin

```bash
node bin/nautilus-import.js \
  --from ~/.dsh/nautilus/memories.jsonl \
  --to ~/.nautilus
```

- old records without `tier` are treated as verified;
- `trace` is skipped by default (use `--include-traces`);
- automatic dedupe and redaction (`sk-*`, api key, token, password).

## Protocol master-key rotation

```bash
node bin/nautilus-rekey.js \
  --db ~/.nautilus/nautilus-protocol.db \
  --old "old-secret" --new "new-secret"
```

- if the old DB is plaintext, leave `--old` empty to encrypt it;
- after rotation the old password stops working immediately;
- back up the DB file before rotating.

## Design

- pure ESM, no external deps; data lives in local JSONL/SQLite;
- memory record: `id/layer/kind/text/tags/entities/confidence/source/tier/evidenceRefs/createdAt`;
- search: English tokens + Chinese bigrams, ranked by hit rate, tier, confidence;
- only verified memories are injected by default — better absent than wrong.

## Roadmap

See [ROADMAP.md](ROADMAP.md). Completed: Phase 0 (core library + MCP + migration), Phase 1 (SQLite/WAL + namespace + HTTP API),
Phase 2 context layer (`memory_context` + frameworks), Phase 3 group chat/plan voting/protected protocols/governor/**collab wake**,
Phase 4 web panel/namespace/edit/export, decision journal/trajectory export, protocol encryption + key rotation, cross-framework policies;
and v0.12.0 LoRA Studio. Tests: 96/96.

## Release & security

- [docs/RELEASE.md](docs/RELEASE.md): release notes, compatibility matrix, migration
- [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md): client configuration & verification checklist
- [docs/CLIENT-VALIDATION.md](docs/CLIENT-VALIDATION.md): real-client validation evidence
- [docs/GITHUB-RELEASE.md](docs/GITHUB-RELEASE.md): GitHub Release draft
- [docs/SECURITY.md](docs/SECURITY.md): authentication, protocol encryption, boundaries
- [CHANGELOG.md](CHANGELOG.md)

## 🧪 Experience distillation

We do not train on Claude's outputs. Train on **your own** task trajectories, environment results and method/anti cards; Claude is just the interaction tool.
Anthropic's terms prohibit training models on its services without written permission — see [docs/LEGAL.md](docs/LEGAL.md).

```text
journal hook → memory_export (7 items)
  → nautilus-distill (train/eval split)
  → distill/train_qlora.py (QLoRA)
  → distill/eval_qa.py (exact match)
```

Small CPU experiments (SmolLM2-135M, pipeline only). **The blunt truth first: factual-memory holdout is 0/10 — it only proves memorization of training bindings, not generalization. The real signal is the 3-step behavioral sequence and anti-card.**

| Task | Result |
| --- | --- |
| 20 numeric-code facts | base 0/20 → LoRA 10/20 exact, holdout 0 |
| Random English-word facts | 135M 0/16 (capacity) |
| 3-step agent tool sequence | seen 8/8, **holdout 12/12 coverage** (m12–m23 untrained) |
| Hard preference DPO | held-out preference 3/4 → 4/4; only 4 pairs, a pipeline smoke, not an effect claim |

```bash
node bin/nautilus-distill.js --export ~/.nautilus/exports/<ts> --out ./distill-data
python distill/train_qlora.py --model Qwen/Qwen3-8B --train ./distill-data/train.jsonl --out ./adapter
python distill/eval_qa.py --model Qwen/Qwen3-8B --adapter ./adapter --eval ./distill-data/holdout.jsonl --out eval.json
```

Conclusion: **method cards / path reproduction generalize to unseen modules; factual memory depends on model capacity. 135M CPU only proves the pipeline; 9B is the production path.**
Newer 9B results (strict scoring) are honestly negative — see [docs/NEGATIVE-RESULT-9B-20261216.md](docs/NEGATIVE-RESULT-9B-20261216.md).

## Release boundaries

- [docs/FINAL-REPORT.md](docs/FINAL-REPORT.md): final experiment & capability report
- [docs/CLAIMS.md](docs/CLAIMS.md): what you may / may not claim
- [docs/LEGAL.md](docs/LEGAL.md): training-data boundaries

## License

MIT — see [LICENSE](LICENSE).
