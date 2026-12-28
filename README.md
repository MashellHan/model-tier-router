# Model Tier Router

English | [简体中文](./README.zh-CN.md)

An open-source, evidence-backed **Agent Skill** that automatically classifies coding models and reasoning effort levels into **Frontier / Standard / Quick** tiers using live authoritative benchmarks and local model availability.

Instead of hardcoding model names (which go stale every 2–3 months) or letting an LLM guess which model is "flagship" vs "fast", `model-tier-router` pulls verifiable public benchmarks, probes what is actually callable on your machine, and outputs deterministic recommendations ready for subagent delegation.

## Why This Exists

- **Models rotate constantly**: Hardcoding `model X` in an agent prompt or desktop app goes stale quickly.
- **LLM intuition is unreliable**: Even strong models confuse sibling model tiers or forget how much `reasoning_effort` changes latency and accuracy.
- **`(model, effort)` is the real routing unit**: For example, `GPT-6.3 Astra (max)` has `192s` TTFA vs `3.2s` at `medium`; `Gemini 4 Hydrogen (high)` hits `59%` Terminal-Bench while `medium` drops below `30%`.
- **Cheap ≠ safe for coding**: Ultra-cheap models can score `< 20%` on Terminal-Bench; a hard quality floor protects even simple HTML/CSS fixes from broken edits.

## Authoritative Data Sources

Every recommendation cites its exact source and sync timestamp:

1. **Artificial Analysis Coding Agent Index v2.1** (`https://artificialanalysis.ai/agents/coding-agents`) — per-harness × model × effort scores (`Index`, `Terminal-Bench 4.1`, `FrontierCode 2.0`, `SWE-Atlas-QnA`, real agent wall time, cost/task).
2. **Artificial Analysis Intelligence Index v5.1** (`https://artificialanalysis.ai/leaderboards/models`) — all per-effort variants (not collapsed to a single effort), measured `outputSpeed` (tok/s) and `timeToFirstAnswerToken` (TTFA).
3. **Vals Index v2.3** (`https://www.vals.ai/benchmarks/vals_index`) — cross-industry agentic coding & economic benchmark corroboration.
4. **models.dev** (`https://models.dev/api.json`) & **OpenRouter** (`https://openrouter.ai/api/v1/models`) — official API pricing, context windows, and release dates.
5. **Optional Local Bench Overlay** — reads local `perf_runs.json` and `rubric_scores.json` (e.g. from MausBot `raven-model-bench`) to display local measurements alongside public scores without silently promoting unranked models.

## Quick Start

Requires Node.js >= 20 (zero external npm dependencies).

```bash
# 1. Sync public benchmarks + probe local available models + compute tiers
npm run update

# 2. Ask for a tier recommendation (JSON or MausBot start_thread format)
node scripts/recommend.mjs --tier frontier --format mausbot
node scripts/recommend.mjs --tier standard --format mausbot
node scripts/recommend.mjs --tier quick --format mausbot

# 3. Switch between subscription mode (speed + accuracy) and API pay-per-token mode
node scripts/rank-tiers.mjs --billing subscription
node scripts/rank-tiers.mjs --billing api

# 4. Run global public ranking without a local runtime
node scripts/rank-tiers.mjs --mode global --billing api
```

## Installing as an Agent Skill

```bash
cp -R . ~/.agents/skills/model-tier-router
```

## Scheduled Updates

`.github/workflows/update-benchmarks.yml` refreshes `data/benchmarks.json` and `data/coding-tiers-global.json` on a weekly (or manual) schedule so downstream agents and Mini Apps can consume fresh benchmark snapshots without touching app code.

## License

[MIT](LICENSE)
