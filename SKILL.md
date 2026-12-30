---
name: model-tier-router
description: "Evidence-backed coding model tier router. Use whenever calling start_thread, choosing model_selection for a child thread or background task, delegating coding subagents, picking a model + reasoning effort by task complexity (Frontier / Standard / Quick), refreshing coding benchmarks, or checking which local models fit each tier. Always query recommend.mjs fresh instead of guessing from memory or reusing stale earlier thread failures."
---

# Model Tier Router — Agent Skill

Choose the right `(instanceId, model, effort)` for each coding task using **live authoritative public benchmarks** + **local availability discovery**, instead of hardcoding model names or guessing from stale LLM memory.

## Hard Rules

1. **Zero guesswork & always query fresh**: Never classify a model as "frontier" or "fast" from memory, and do not skip querying `scripts/recommend.mjs` because an earlier turn hit a driver error—routing and local inventory update dynamically. Every recommendation must come from `scripts/recommend.mjs` or `data/coding-tiers.json` with explicit source attribution and `benchmarkSyncedAt`.
2. **Always bind `(model, effort)` together**: The same model at `max` vs `medium` has dramatically different latency and capability (for example, `GPT-6.3 Astra (max)` has `192s` TTFA vs `3.2s` at `medium`, while `Gemini 4 Hydrogen (high)` scores `59%` TB vs `29%` at `medium`).
3. **Respect the coding quality floor**: Cheap models below the deterministic floor (e.g., Terminal-Bench < 48% or FrontierCode < 33%) are excluded from `quick` even if fast, so trivial edits do not corrupt code.
4. **Keep unranked models honest**: Models without public benchmark scores are labeled `local-bench-only` or `unranked` and are never silently promoted to primary tiers.

## Coding Tiers (v0.1 — 3 Tiers)

Prefer **`standard` as the default** when passing `model_selection` to coding subagents—today's `standard` models already have ample capability for most engineering work. Pick `quick` for lighter scoped tasks and `frontier` whenever a task genuinely benefits from maximum reasoning depth.

| Tier | When to Use | Typical Examples |
| :--- | :--- | :--- |
| **`standard` (Default)** | Default choice for everyday development needing solid multi-file reasoning with fast turnaround—including adding a new page/route/trail on an existing pattern. | Feature implementation, adding a new ski trail/scene following existing patterns, API wiring, UI component changes, unit/integration test suites, normal bugfixes, routine refactors. |
| **`quick`** | Scoped, low-risk, or read-only tasks where fast start and high throughput matter, while still passing the coding quality floor. | HTML/CSS/layout tweaks, copy or favicon/icon updates, isolated single-file bugs, read-only repo/browser verification. |
| **`frontier`** | Reserve strictly for greenfield high-stakes engineering where `standard` is genuinely insufficient or failed verification on retry. | Designing a brand-new 3D/rendering engine from scratch, cross-module architecture redesign, hard concurrency/security root-cause fixes, large risky refactors. |

## Quick Workflow for Orchestrator Agents

### 1. Check freshness and refresh if stale (> 7 days or missing local inventory)

```bash
cd <skill-dir>
npm run update
```

`npm run update` runs three read-only steps:
1. `scripts/sync-benchmarks.mjs` — fetches authoritative public leaderboards & pricing (`data/benchmarks.json`):
   - **Artificial Analysis Coding Agent Index v2.1** (`https://artificialanalysis.ai/agents/coding-agents`)
   - **Artificial Analysis Intelligence Index v5.1** per-effort (`https://artificialanalysis.ai/leaderboards/models`)
   - **Vals Index v2.3** (`https://www.vals.ai/benchmarks/vals_index`)
   - **models.dev** (`https://models.dev/api.json`) + **OpenRouter** (`https://openrouter.ai/api/v1/models`)
2. `scripts/probe-local.mjs` — read-only discovery of locally callable models (OpenMausBot `/api/instances` or OpenAI-compatible `/v1/models`) plus optional local `model-bench` evidence (`perf_runs.json` & `rubric_scores.json`).
3. `scripts/rank-tiers.mjs` — computes deterministic `frontier` / `standard` / `quick` rankings (`data/coding-tiers.json`).

### 2. Query a tier recommendation before spawning a subagent

For **MausBot `start_thread`** (returns a ready-to-pass `model_selection` object matching `{ instanceId, model, effort }`):

```bash
node ~/.agents/skills/model-tier-router/scripts/recommend.mjs --tier frontier --format mausbot
node ~/.agents/skills/model-tier-router/scripts/recommend.mjs --tier standard --format mausbot
node ~/.agents/skills/model-tier-router/scripts/recommend.mjs --tier quick --format mausbot
```

Then pass the returned `model_selection` directly to `start_thread({ title, message, report_back: true, model_selection })`. For Antigravity (`instanceId: "antigravity"`), `list_models` shows the base model id (e.g. `gemini-4-neon`) while `start_thread` natively parses the thinking-level suffix (e.g. `gemini-4-neon-high` → `model: "gemini-4-neon", variant: "high"`), so verify the base model exists under `antigravity` in `list_models` and pass the returned `model_selection.model` as-is rather than treating a missing suffixed entry in `list_models` as unavailable. Pass `--billing api` if paying per-token API rates (default is `--billing subscription`, which prioritizes coding accuracy, wall time, TTFA, and tok/s over raw token price).

### 3. Quality Gate & Escalation Rule

- **Router / Lead owns acceptance**: Even when delegating a `quick` or `standard` worker, verify the diff/tests before closing the task.
- **Auto-escalate one tier on retry**: If a `quick` worker fails verification or hits a subtle multi-file regression, re-run the fix on `standard` (or `standard` → `frontier`) instead of looping on the same low tier.


### 4. Native `invoke_subagent` Tiering & Engine Compatibility

- **Never pair `instanceId: "codex"` with `gemini-*` models** (e.g. `raven::gemini-4-neon`): Codex cannot convert tool schemas for Gemini models and fails immediately. Always run Gemini models on `antigravity` (or `opencodeGo`).
- **Do not blindly pass `Model: "inherit"` to native `invoke_subagent`**:
  - Use lightweight models (`flash` / `flash_lite` or `quick` tier like `gemini-4-hydrogen-high`) for read-only repo scans, batch text translation, log collection, and status monitoring.
  - Keep `inherit` / `standard` only when the subagent writes non-trivial code, performs multi-file edits, or needs deep reasoning.
- **Scope child threads to prevent `HTTP 408 / 413` payload blowups**:
  - Split mega-tasks (> ~80 tool calls or > 25–30 min) into smaller sequential or parallel child threads with explicit file manifests, especially on `gpt-6.3-astra (max)`.
  - For video or multi-image visual inspection, inspect at `medium` resolution in small batches instead of loading multiple full `.mp4` files plus many `high`-resolution sheets into a single session.

## Extending to Future Categories

`config/tier-policy.json` is structured under `categories.<name>` (`coding` in v0.1). Future categories (such as `image-gen`, `vision`, `long-context`) plug into the same policy + sync + rank pipeline without changing how orchestrators call `recommend.mjs`.
