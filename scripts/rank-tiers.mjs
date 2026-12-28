#!/usr/bin/env node
/**
 * Generate deterministic coding model tiers from data/benchmarks.json + data/local-inventory.json.
 *
 * Usage:
 *   node scripts/rank-tiers.mjs [--billing subscription|api] [--mode local|global] [--out data/coding-tiers.json]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rankCodingTiers } from './lib/tier-engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const BENCH_PATH = resolve(getArg('--benchmarks', join(ROOT, 'data/benchmarks.json')));
const LOCAL_PATH = resolve(getArg('--local', join(ROOT, 'data/local-inventory.json')));
const POLICY_PATH = resolve(getArg('--policy', join(ROOT, 'config/tier-policy.json')));
const BILLING_MODE = getArg('--billing', 'subscription');
const MODE = getArg('--mode', existsSync(LOCAL_PATH) ? 'local' : 'global');
const OUT_PATH = resolve(getArg('--out', join(ROOT, 'data/coding-tiers.json')));
const NO_OVERRIDES = process.argv.includes('--no-overrides') || MODE === 'global';
const OVERRIDES_PATH = resolve(getArg('--overrides', join(homedir(), '.config/model-tier-router/overrides.json')));

function fmt(v, suffix = '') {
  return v == null ? '-' : `${v}${suffix}`;
}

function printTable(result) {
  console.log(`\nModel Tier Router — Coding Tiers (${result.mode} | billing=${result.billingMode})`);
  console.log(`Benchmarks synced: ${result.benchmarkSyncedAt} | Top Coding Score: ${result.topCodingScore}\n`);

  for (const tierId of ['frontier', 'standard', 'quick']) {
    const t = result.tiers[tierId];
    if (!t) continue;
    console.log(`=== ${t.label} ===`);
    console.log(`Intent: ${t.intent}`);
    if (!t.recommendations.length) {
      console.log('  (no qualifying local model)\n');
      continue;
    }
    for (let i = 0; i < t.recommendations.length; i++) {
      const r = t.recommendations[i];
      const m = r.metrics;
      const star = r.key === t.primary?.key ? '★ PRIMARY' : `#${i + 1}`;
      const price = m.inputPricePerM != null ? `$${m.inputPricePerM}/$${m.outputPricePerM}` : '-';
      const ctrl = r.effortControl === 'effort' ? '' : ` [${r.effortControl}]`;
      const localNote = m.localRubricScore != null ? ` | localRubric=${m.localRubricScore}` : '';
      const effortNote = r.effortNote ? `\n            note: ${r.effortNote}` : '';
      const overrideNote = r.overrideNote ? `\n            override: ${r.overrideNote}` : '';
      console.log(
        `  ${star.padEnd(9)} ${r.instanceId}/${r.modelId} (${r.effort})${ctrl}\n` +
          `            score=${fmt(m.codingScore)} | agentIdx=${fmt(m.agentIndex)} | TB=${fmt(m.terminalBench, '%')} | FC2=${fmt(m.frontierCode, '%')} | ` +
          `wall=${fmt(m.wallTimeMin, 'm')} | TTFA=${fmt(m.ttfaSec, 's')} | speed=${fmt(m.outputSpeedTps, ' tok/s')} | ${price}${localNote}${effortNote}${overrideNote}`,
      );
    }
    console.log('');
  }

  if (result.superseded?.length) {
    console.log('=== Pruned Older Generations (Superseded in Family) ===');
    for (const s of result.superseded) {
      console.log(`  - ${s.modelSlug} (score=${fmt(s.bestCodingScore)}) -> superseded by ${s.supersededBy} (score=${fmt(s.latestCodingScore)})`);
    }
    console.log('');
  }

  if (result.localBenchOnly.length) {
    console.log('=== Local-Bench-Only (No Public AA/Vals Score Yet) ===');
    for (const u of result.localBenchOnly) {
      console.log(
        `  - ${u.instanceId}/${u.modelId}: localRubric=${fmt(u.metrics.localRubricScore)} | pass=${fmt(u.metrics.localPassRatePct, '%')} | ` +
          `localSpeed=${fmt(u.metrics.localTps, ' tok/s')} | price=$${fmt(u.metrics.inputPricePerM)}/$${fmt(u.metrics.outputPricePerM)}`,
      );
    }
    console.log('');
  }

  if (result.belowFloor.length) {
    console.log('=== Excluded (Below Coding Quality Floor) ===');
    for (const b of result.belowFloor) {
      console.log(
        `  - ${b.modelSlug} (${b.bestEffort}): score=${fmt(b.codingScore)} | TB=${fmt(b.terminalBench, '%')} | FC2=${fmt(b.frontierCode, '%')} — ${b.reason}`,
      );
    }
    console.log('');
  }
}

const benchmarks = JSON.parse(readFileSync(BENCH_PATH, 'utf8'));
const policy = JSON.parse(readFileSync(POLICY_PATH, 'utf8'));
const localInventory = MODE === 'local' && existsSync(LOCAL_PATH) ? JSON.parse(readFileSync(LOCAL_PATH, 'utf8')) : null;
const overrides = !NO_OVERRIDES && existsSync(OVERRIDES_PATH) ? JSON.parse(readFileSync(OVERRIDES_PATH, 'utf8')) : null;

const result = rankCodingTiers(benchmarks, localInventory, policy, {
  mode: MODE,
  billingMode: BILLING_MODE,
  overrides,
});

mkdirSync(dirname(OUT_PATH), { recursive: true });
writeFileSync(OUT_PATH, JSON.stringify(result, null, 2));

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(result, null, 2));
} else {
  printTable(result);
}
