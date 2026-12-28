#!/usr/bin/env node
/**
 * Fast CLI recommender for agents & subagent orchestrators.
 *
 * Usage:
 *   node scripts/recommend.mjs --tier frontier|standard|quick [--billing subscription|api] [--format json|mausbot]
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rankCodingTiers } from './lib/tier-engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function getArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const TIER = (getArg('--tier', 'standard') || 'standard').toLowerCase();
const BILLING = getArg('--billing', 'subscription');
const FORMAT = getArg('--format', 'json');
const BENCH_PATH = resolve(getArg('--benchmarks', join(ROOT, 'data/benchmarks.json')));
const LOCAL_PATH = resolve(getArg('--local', join(ROOT, 'data/local-inventory.json')));
const POLICY_PATH = resolve(getArg('--policy', join(ROOT, 'config/tier-policy.json')));
const NO_OVERRIDES = process.argv.includes('--no-overrides');
const OVERRIDES_PATH = resolve(getArg('--overrides', join(homedir(), '.config/model-tier-router/overrides.json')));

if (!existsSync(BENCH_PATH)) {
  console.error(`[error] Missing ${BENCH_PATH}. Run "npm run update" first.`);
  process.exit(1);
}

const benchmarks = JSON.parse(readFileSync(BENCH_PATH, 'utf8'));
const policy = JSON.parse(readFileSync(POLICY_PATH, 'utf8'));
const localInventory = existsSync(LOCAL_PATH) ? JSON.parse(readFileSync(LOCAL_PATH, 'utf8')) : null;
const overrides = !NO_OVERRIDES && existsSync(OVERRIDES_PATH) ? JSON.parse(readFileSync(OVERRIDES_PATH, 'utf8')) : null;
const ranked = rankCodingTiers(benchmarks, localInventory, policy, {
  mode: localInventory ? 'local' : 'global',
  billingMode: BILLING,
  overrides,
});

const tierData = ranked.tiers[TIER];
if (!tierData) {
  console.error(`[error] Unknown tier "${TIER}". Valid coding tiers: frontier, standard, quick.`);
  process.exit(1);
}

const primary = tierData.primary;
if (!primary) {
  console.error(`[error] No qualifying local model found for tier "${TIER}".`);
  process.exit(2);
}

if (FORMAT === 'mausbot') {
  // Direct drop-in payload for MausBot start_thread({ model_selection })
  const toMausbotSelection = (entry) => {
    const ms = { instanceId: entry.instanceId, model: entry.modelSelection?.model || entry.modelId };
    if (entry.effortControl === 'effort') ms.effort = entry.effort;
    return ms;
  };
  const ms = toMausbotSelection(primary);
  console.log(
    JSON.stringify(
      {
        tier: TIER,
        model_selection: ms,
        effortControl: primary.effortControl,
        benchmarkSyncedAt: ranked.benchmarkSyncedAt,
        evidenceSources: primary.evidenceSources,
        metrics: primary.metrics,
        fallbacks: tierData.recommendations.slice(1, 3).map((r) => ({
          ...toMausbotSelection(r),
          codingScore: r.metrics.codingScore,
          ttfaSec: r.metrics.ttfaSec,
        })),
      },
      null,
      2,
    ),
  );
} else {
  console.log(
    JSON.stringify(
      {
        tier: TIER,
        label: tierData.label,
        intent: tierData.intent,
        benchmarkSyncedAt: ranked.benchmarkSyncedAt,
        billingMode: BILLING,
        primary,
        fallbacks: tierData.recommendations.slice(1, 3),
        sources: ranked.sources,
      },
      null,
      2,
    ),
  );
}
