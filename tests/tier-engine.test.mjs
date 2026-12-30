import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalModelSlug, compareVersions, normEffort, parseModelFamily } from '../scripts/lib/normalize.mjs';
import { rankCodingTiers } from '../scripts/lib/tier-engine.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const POLICY = JSON.parse(readFileSync(join(ROOT, 'config/tier-policy.json'), 'utf8'));

test('canonicalModelSlug normalizes prefixes, dots, and provider suffixes consistently', () => {
  assert.equal(canonicalModelSlug('raven::gpt-6.3-astra'), 'gpt-6-3-astra');
  assert.equal(canonicalModelSlug('gpt-6-3-astra'), 'gpt-6-3-astra');
  assert.equal(canonicalModelSlug('raven/gemini-4-neon'), 'gemini-4-neon');
  assert.equal(canonicalModelSlug('gpt-6.2-sol+priority'), 'gpt-6-2-sol');
  assert.equal(canonicalModelSlug('deepseek-official/deepseek-flash', 'DeepSeek-V4.1-Flash'), 'deepseek-v4-1-flash');
});

test('parseModelFamily and compareVersions group generations cleanly', () => {
  const a63 = parseModelFamily('gpt-6-3-astra');
  const a62 = parseModelFamily('gpt-6-2-astra');
  const a60 = parseModelFamily('gpt-6-astra');
  assert.equal(a63.family, 'gpt-astra');
  assert.equal(a62.family, 'gpt-astra');
  assert.equal(a60.family, 'gpt-astra');
  assert.ok(compareVersions(a63.version, a62.version) > 0);
  assert.ok(compareVersions(a62.version, a60.version) > 0);

  const m21 = parseModelFamily('mai-code-2-1');
  const m20 = parseModelFamily('mai-code-2');
  assert.equal(m21.family, 'mai-code');
  assert.equal(m20.family, 'mai-code');
  assert.ok(compareVersions(m21.version, m20.version) > 0);
});

test('normEffort handles variants and AA labels', () => {
  assert.equal(normEffort('Extra'), 'xhigh');
  assert.equal(normEffort('Max, Default Fallback'), 'max');
  assert.equal(normEffort('Non-reasoning'), 'none');
  assert.equal(normEffort('Medium'), 'medium');
});

test('rankCodingTiers keeps heavyweights in Frontier, fast mid-price in Standard, efficient in Quick, and prunes superseded models', () => {
  const benchmarks = {
    syncedAt: '2026-12-25T00:00:00.000Z',
    sources: [{ id: 'fixture', name: 'Fixture', url: 'https://example.com', ok: true }],
    codingAgents: [
      {
        modelSlug: 'gpt-6-3-astra',
        effort: 'max',
        agentName: 'Codex',
        harnessFamily: 'codex',
        isRouter: false,
        indexScore: 56,
        terminalBench: 66.5,
        frontierCode: 45,
        wallTimeMin: 23,
        costPerTaskUsd: 6.2,
      },
      {
        modelSlug: 'gpt-6-3-astra',
        effort: 'xhigh',
        agentName: 'Codex',
        harnessFamily: 'codex',
        isRouter: false,
        indexScore: 54.5,
        terminalBench: 65.7,
        frontierCode: 43.5,
        wallTimeMin: 14.4,
        costPerTaskUsd: 3.1,
      },
      {
        modelSlug: 'gpt-6-3-astra',
        effort: 'high',
        agentName: 'Codex',
        harnessFamily: 'codex',
        isRouter: false,
        indexScore: 54,
        terminalBench: 67,
        frontierCode: 44,
        wallTimeMin: 10.5,
        costPerTaskUsd: 2.1,
      },
      {
        modelSlug: 'gpt-6-2-astra',
        effort: 'max',
        agentName: 'Codex',
        harnessFamily: 'codex',
        isRouter: false,
        indexScore: 53.5,
        terminalBench: 63.6,
        frontierCode: 41.7,
        wallTimeMin: 25,
        costPerTaskUsd: 5.1,
      },
      {
        modelSlug: 'gemini-4-neon',
        effort: 'high',
        agentName: 'Antigravity CLI',
        harnessFamily: 'antigravity',
        isRouter: false,
        indexScore: 55.2,
        terminalBench: 64.6,
        frontierCode: 41.4,
        wallTimeMin: 23,
        costPerTaskUsd: 4.1,
      },
      {
        modelSlug: 'gemini-4-hydrogen',
        effort: 'high',
        agentName: 'Antigravity CLI',
        harnessFamily: 'antigravity',
        isRouter: false,
        indexScore: 50.4,
        terminalBench: 59.1,
        frontierCode: 37.6,
        wallTimeMin: 15,
        costPerTaskUsd: 1.5,
      },
      {
        modelSlug: 'gpt-6-luna',
        effort: 'high',
        agentName: 'Codex',
        harnessFamily: 'codex',
        isRouter: false,
        indexScore: 25,
        terminalBench: 15,
        frontierCode: 24,
        wallTimeMin: 8,
        costPerTaskUsd: 0.2,
      },
    ],
    modelVariants: [
      {
        modelSlug: 'gpt-6-3-astra',
        effort: 'max',
        terminalBench: 66.2,
        frontierCode: 48.4,
        ttfaSec: 192,
        outputSpeedTps: 46,
        inputPricePerM: 8,
        outputPricePerM: 40,
      },
      {
        modelSlug: 'gpt-6-3-astra',
        effort: 'xhigh',
        terminalBench: 66.7,
        frontierCode: 44.7,
        ttfaSec: 51.3,
        outputSpeedTps: 46.4,
        inputPricePerM: 8,
        outputPricePerM: 40,
      },
      {
        modelSlug: 'gpt-6-3-astra',
        effort: 'high',
        terminalBench: 64.1,
        frontierCode: 45,
        ttfaSec: 16.2,
        outputSpeedTps: 49,
        inputPricePerM: 8,
        outputPricePerM: 40,
      },
      {
        modelSlug: 'gpt-6-2-astra',
        effort: 'max',
        terminalBench: 63.6,
        frontierCode: 41.7,
        ttfaSec: 90,
        outputSpeedTps: 48,
        inputPricePerM: 8,
        outputPricePerM: 40,
      },
      {
        modelSlug: 'gemini-4-neon',
        effort: 'high',
        terminalBench: 63.6,
        frontierCode: 43.3,
        ttfaSec: 27.8,
        outputSpeedTps: 126,
        inputPricePerM: 3,
        outputPricePerM: 15,
      },
      {
        modelSlug: 'gemini-4-hydrogen',
        effort: 'high',
        terminalBench: 56.1,
        frontierCode: 36.3,
        ttfaSec: 12.5,
        outputSpeedTps: 193,
        inputPricePerM: 1.5,
        outputPricePerM: 7.5,
      },
      {
        modelSlug: 'gpt-6-luna',
        effort: 'high',
        terminalBench: 5.1,
        frontierCode: 18.6,
        ttfaSec: 8.7,
        outputSpeedTps: 127,
        inputPricePerM: 0.1,
        outputPricePerM: 0.5,
      },
    ],
    valsBySlug: {},
    catalogBySlug: {},
  };

  const localInventory = {
    probedAt: '2026-12-25T00:00:00.000Z',
    candidates: [
      {
        instanceId: 'codex',
        instanceName: 'Codex',
        harnessFamily: 'codex',
        modelId: 'raven::gpt-6.3-astra',
        label: 'gpt-6.3-astra',
        modelSlug: 'gpt-6-3-astra',
        supportsEffortParam: true,
        supportsVariants: false,
        hasAgentTools: true,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        instanceId: 'codex',
        instanceName: 'Codex',
        harnessFamily: 'codex',
        modelId: 'raven::gpt-6.2-astra',
        label: 'gpt-6.2-astra',
        modelSlug: 'gpt-6-2-astra',
        supportsEffortParam: true,
        supportsVariants: false,
        hasAgentTools: true,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      },
      {
        instanceId: 'antigravity',
        instanceName: 'Google Gemini (Antigravity)',
        harnessFamily: 'antigravity',
        modelId: 'gemini-4-neon',
        label: 'gemini-4-neon',
        modelSlug: 'gemini-4-neon',
        supportsEffortParam: false,
        supportsVariants: true,
        hasAgentTools: true,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        instanceId: 'antigravity',
        instanceName: 'Google Gemini (Antigravity)',
        harnessFamily: 'antigravity',
        modelId: 'gemini-4-hydrogen',
        label: 'gemini-4-hydrogen',
        modelSlug: 'gemini-4-hydrogen',
        supportsEffortParam: false,
        supportsVariants: true,
        hasAgentTools: true,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        instanceId: 'codex',
        instanceName: 'Codex',
        harnessFamily: 'codex',
        modelId: 'raven::gpt-6-luna',
        label: 'gpt-6-luna',
        modelSlug: 'gpt-6-luna',
        supportsEffortParam: true,
        supportsVariants: false,
        hasAgentTools: true,
        supportedEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
      {
        instanceId: 'codex',
        instanceName: 'Codex',
        harnessFamily: 'codex',
        modelId: 'raven::unranked-custom',
        label: 'unranked-custom',
        modelSlug: 'unranked-custom',
        supportsEffortParam: true,
        supportsVariants: false,
        hasAgentTools: true,
        supportedEfforts: ['high'],
      },
    ],
    localBenchBySlug: {},
  };

  const res = rankCodingTiers(benchmarks, localInventory, POLICY, {
    mode: 'local',
    billingMode: 'subscription',
  });

  // Heavyweight gpt-6.3-astra (max & xhigh) belongs in Frontier (high excluded), NOT Standard
  assert.equal(res.tiers.frontier.primary.modelSlug, 'gpt-6-3-astra');
  assert.equal(res.tiers.frontier.primary.effort, 'max');
  assert.equal(
    res.tiers.frontier.recommendations.some((r) => r.modelSlug === 'gpt-6-3-astra' && r.effort === 'xhigh'),
    true,
  );
  assert.equal(
    res.tiers.frontier.recommendations.some((r) => r.effort === 'high'),
    false,
  );
  assert.equal(
    res.tiers.standard.recommendations.some((r) => r.modelSlug === 'gpt-6-3-astra'),
    false,
  );
  // Standard primary should be Gemini 4 Neon (high), and exact Quick variant gemini-4-hydrogen (high) should be deduped from Standard
  assert.equal(res.tiers.standard.primary.modelSlug, 'gemini-4-neon');
  assert.equal(res.tiers.standard.primary.effort, 'high');
  assert.equal(
    res.tiers.standard.recommendations.some((r) => r.modelSlug === 'gemini-4-hydrogen' && r.effort === 'high'),
    false,
  );
  // Quick primary should be Gemini 4 Hydrogen (high)
  assert.equal(res.tiers.quick.primary.modelSlug, 'gemini-4-hydrogen');
  assert.equal(res.tiers.quick.primary.effort, 'high');

  // Local override can trial-pin a qualifying model as primary without mutating benchmark scores
  const pinned = rankCodingTiers(benchmarks, localInventory, POLICY, {
    mode: 'local',
    billingMode: 'subscription',
    overrides: {
      pinPrimary: {
        standard: { modelSlug: 'gemini-4-neon', effort: 'high', reason: 'trial' },
      },
    },
  });
  assert.equal(pinned.appliedOverrides.length, 1);
  assert.equal(pinned.tiers.standard.primary.overrideNote, 'Pinned via local overrides (trial)');
  // Superseded older generation gpt-6.2-astra should be pruned automatically
  assert.equal(
    res.superseded.some((s) => s.modelSlug === 'gpt-6-2-astra' && s.supersededBy === 'gpt-6-3-astra'),
    true,
  );
  assert.equal(
    res.tiers.frontier.recommendations.some((r) => r.modelSlug === 'gpt-6-2-astra'),
    false,
  );
  // Cheap model below coding floor must not appear in quick
  assert.equal(
    res.tiers.quick.recommendations.some((r) => r.modelSlug === 'gpt-6-luna'),
    false,
  );
  assert.equal(
    res.belowFloor.some((b) => b.modelSlug === 'gpt-6-luna'),
    true,
  );
  assert.equal(
    res.unranked.some((u) => u.modelSlug === 'unranked-custom'),
    true,
  );
});

test('rankCodingTiers excludes incompatible codex + gemini local candidates', () => {
  const fakeBench = {
    syncedAt: '2026-12-30T00:00:00.000Z',
    sources: [],
    codingAgents: [
      {
        modelSlug: 'gemini-4-neon',
        effort: 'high',
        agentName: 'Antigravity CLI',
        harnessFamily: 'antigravity',
        isRouter: false,
        indexScore: 55.3,
        terminalBench: 64.7,
        frontierCode: 41.4,
        wallTimeMin: 20,
        costPerTaskUsd: 4.0,
      },
    ],
    modelVariants: [
      {
        modelSlug: 'gemini-4-neon',
        effort: 'high',
        terminalBench: 64.7,
        frontierCode: 41.4,
        ttfaSec: 25,
        outputSpeedTps: 125,
        inputPricePerM: 3,
        outputPricePerM: 15,
      },
    ],
    valsIndex: [],
    pricing: {},
  };
  const fakeLocal = {
    candidates: [
      {
        instanceId: 'codex',
        instanceName: 'Codex',
        harnessFamily: 'codex',
        modelId: 'raven::gemini-4-neon',
        modelSlug: 'gemini-4-neon',
        supportsEffortParam: true,
        supportsVariants: false,
        hasAgentTools: true,
        supportedEfforts: ['high'],
      },
      {
        instanceId: 'antigravity',
        instanceName: 'Google Gemini (Antigravity)',
        harnessFamily: 'antigravity',
        modelId: 'gemini-4-neon',
        modelSlug: 'gemini-4-neon',
        supportsEffortParam: false,
        supportsVariants: true,
        hasAgentTools: true,
        supportedEfforts: ['high'],
      },
    ],
    localBenchBySlug: {},
  };
  const res = rankCodingTiers(fakeBench, fakeLocal, POLICY, { mode: 'local' });
  const allRecs = Object.values(res.tiers).flatMap((t) => t.recommendations || []);
  assert.equal(allRecs.some((r) => r.instanceId === 'codex' && r.modelSlug.includes('gemini')), false);
  assert.equal(allRecs.some((r) => r.instanceId === 'antigravity' && r.modelSlug === 'gemini-4-neon'), true);
});
