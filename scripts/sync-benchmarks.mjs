#!/usr/bin/env node
/**
 * Sync authoritative public coding benchmarks, live speed telemetry, and official pricing
 * into data/benchmarks.json.
 *
 * Authoritative public sources (zero LLM guesswork):
 *   1. Artificial Analysis Coding Agent Index v2.1  (https://artificialanalysis.ai/agents/coding-agents)
 *      Per-harness x model x effort runs: Index, Terminal-Bench 4.1, FrontierCode 2.0,
 *      SWE-Atlas-QnA, cost/task, real agent wall time, steps, cache hit rate.
 *   2. Artificial Analysis Intelligence Index v5.1  (https://artificialanalysis.ai/leaderboards/models)
 *      Full per-(model, effort) variants (NOT collapsed to a single effort): Terminal-Bench 4.1,
 *      FrontierCode 2.0, Intelligence Index, outputSpeed (tok/s), timeToFirstAnswerToken (TTFA),
 *      timeToFirstToken (TTFT), official $/1M pricing.
 *   3. Vals Index v2.3                              (https://www.vals.ai/benchmarks/vals_index)
 *      Cross-industry agentic benchmark (Overall + Coding + cost/latency).
 *   4. models.dev Catalog                           (https://models.dev/api.json)
 *      Official per-1M pricing, context windows, and release dates across providers.
 *   5. OpenRouter Models API                        (https://openrouter.ai/api/v1/models)
 *      Fallback official API pricing & context windows.
 *
 * Usage:
 *   node scripts/sync-benchmarks.mjs [--out data/benchmarks.json]
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  canonicalModelSlug,
  decodeAstro,
  extractBalanced,
  extractEffortFromName,
  extractNextFlightText,
  normEffort,
  normHarnessFamily,
  normSlug,
  numOrNull,
} from './lib/normalize.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36';

function getArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? resolve(process.argv[idx + 1]) : fallback;
}

const OUT_PATH = getArg('--out', resolve(ROOT, 'data/benchmarks.json'));

async function fetchCodingAgents() {
  const url = 'https://artificialanalysis.ai/agents/coding-agents';
  const res = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`AA Coding Agents HTTP ${res.status}`);
  const html = await res.text();
  const full = extractNextFlightText(html);

  const marker = '"benchmarkRows":[';
  const pos = full.indexOf(marker);
  if (pos < 0) throw new Error('AA Coding Agents benchmarkRows marker not found');
  const rawArr = extractBalanced(full, pos + marker.length - 1, '[', ']');
  if (!rawArr) throw new Error('AA Coding Agents benchmarkRows unbalanced');
  const benchmarkRows = JSON.parse(rawArr);

  const bestMarker = '"best":["$","$L6e",null,{"rows":[';
  const bestRows = [];
  const bPos = full.indexOf(bestMarker);
  if (bPos >= 0) {
    const rawBest = extractBalanced(full, bPos + bestMarker.length - 1, '[', ']');
    if (rawBest) {
      try {
        for (const r of JSON.parse(rawBest)) {
          if (r?.id) bestRows.push(r);
        }
      } catch {
        // Best block is optional
      }
    }
  }

  const seenIds = new Set();
  const merged = [];
  for (const r of [...bestRows, ...benchmarkRows]) {
    let resolved = r;
    if (typeof r === 'string') {
      const refM = r.match(/:best:props:rows:(\d+)$/);
      if (refM) resolved = bestRows[Number(refM[1])];
    }
    if (!resolved || typeof resolved !== 'object' || !resolved.id || !resolved.displayLabel) continue;
    if (seenIds.has(resolved.id)) continue;
    seenIds.add(resolved.id);
    merged.push(resolved);
  }

  const rows = [];
  for (const r of merged) {
    const evalMap = new Map();
    for (const e of r.evals || []) {
      const key = String(e.datasetIndexName || e.refDatasetName || '').toLowerCase();
      evalMap.set(key, e);
    }
    const fc = evalMap.get('frontiercode-v2.0');
    const tb = evalMap.get('terminal-bench-v4') || evalMap.get('terminal-bench-4.1');
    const swe = evalMap.get('swe-atlas-qna');
    const rawModelRelease = r.model?.release?.shortName || r.model?.name || r.display?.model || '';
    const modelSlug = canonicalModelSlug(rawModelRelease, r.displayLabel || '');
    const effort = normEffort(r.model?.effort?.label || r.model?.shortSuffix || extractEffortFromName(r.model?.name || ''));
    const agentName = String(r.agentName || r.display?.agent || '');
    const creator = (r.modelCreators && r.modelCreators[0]?.name) || r.agentCreator?.name || r.provider || 'Unknown';

    rows.push({
      entryId: String(r.id),
      displayLabel: String(r.displayLabel),
      shortLabel: String(r.shortLabel || r.displayLabel),
      agentName,
      harnessFamily: normHarnessFamily(agentName),
      modelName: String(r.model?.name || r.display?.model || ''),
      modelSlug,
      effort,
      creator: String(creator),
      isRouter: Boolean(r.isRouter),
      indexScore: numOrNull(r.indexScore, 100, 2),
      terminalBench: numOrNull(tb?.mean?.reward, 100, 2),
      frontierCode: numOrNull(fc?.mean?.reward, 100, 2),
      sweAtlasQna: numOrNull(swe?.mean?.reward, 100, 2),
      costPerTaskUsd: numOrNull(r.mean?.costUsd, 1, 4),
      wallTimeMin: numOrNull(r.mean?.agentWallTimeSec, 1 / 60, 2),
      avgSteps: numOrNull(r.mean?.steps, 1, 1),
      cacheHitPct: numOrNull(r.mean?.cacheHitRate, 100, 1),
    });
  }

  rows.sort((a, b) => (b.indexScore ?? -1) - (a.indexScore ?? -1));
  return {
    source: {
      id: 'aa-coding-agents',
      name: 'Artificial Analysis Coding Agent Index v2.1',
      url,
      count: rows.length,
    },
    rows,
  };
}

async function fetchAAModelVariants() {
  const url = 'https://artificialanalysis.ai/leaderboards/models';
  const res = await fetch(url, {
    headers: { 'User-Agent': UA },
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) throw new Error(`AA Models HTTP ${res.status}`);
  const html = await res.text();
  const full = extractNextFlightText(html);

  const rawModels = [];
  for (const match of full.matchAll(/\{"id":"[0-9a-f-]+","release":\{"slug":"([^"]+)"/g)) {
    const rawObj = extractBalanced(full, match.index, '{', '}', 18000);
    if (!rawObj) continue;
    try {
      rawModels.push(JSON.parse(rawObj));
    } catch {
      // Ignore partial match
    }
  }

  // Keep ALL (modelSlug, effort) variants; deduplicate only exact same (modelSlug, effort) keeping richest row
  const byKey = new Map();
  for (const m of rawModels) {
    const rawSlug = m?.release?.slug || m?.release?.name || m?.name;
    const modelSlug = canonicalModelSlug(rawSlug, m?.name || '');
    if (!modelSlug) continue;
    const effort = extractEffortFromName(m.name || m.shortName || '', m.suffix || '');
    const s = m.scores || {};
    const tb = numOrNull(s['terminalbench-4-1'] ?? s['terminalbench-4-0'], 100, 2);
    const fc = numOrNull(s['frontiercode-2-0'] ?? s['frontiercode'], 100, 2);
    const ii = numOrNull(m.intelligenceIndex, 1, 2);
    const row = {
      modelSlug,
      effort,
      variantName: String(m.name || m.shortName || modelSlug),
      releaseName: String(m.release?.name || m.shortName || m.name || modelSlug),
      vendor: String(m.modelCreatorName || 'Unknown'),
      isReasoning: Boolean(m.isReasoning),
      isOpenWeights: Boolean(m.isOpenWeights),
      deprecated: Boolean(m.deprecated),
      contextWindow: m.contextWindowTokens != null ? Number(m.contextWindowTokens) : null,
      priceClass: m.priceClass || null,
      inputPricePerM: numOrNull(m.price1mInputTokens, 1, 4),
      outputPricePerM: numOrNull(m.price1mOutputTokens, 1, 4),
      cachePricePerM: numOrNull(m.cacheHitPrice, 1, 4),
      outputSpeedTps: numOrNull(m.outputSpeed, 1, 2),
      ttftSec: numOrNull(m.timeToFirstToken, 1, 2),
      ttfaSec: numOrNull(m.timeToFirstAnswerToken, 1, 2),
      intelligenceIndex: ii,
      terminalBench: tb,
      frontierCode: fc,
      automationBench: numOrNull(s['automationbench-aa'], 100, 2),
      hleDiamond: numOrNull(s['hle-diamond'], 100, 2),
    };

    const key = `${modelSlug}::${effort}`;
    const prev = byKey.get(key);
    const richness = (r) =>
      (r.terminalBench != null ? 4 : 0) +
      (r.frontierCode != null ? 4 : 0) +
      (r.outputSpeedTps != null ? 2 : 0) +
      (r.intelligenceIndex != null ? 1 : 0);
    if (!prev || richness(row) > richness(prev) || (richness(row) === richness(prev) && (row.intelligenceIndex ?? -1) > (prev.intelligenceIndex ?? -1))) {
      byKey.set(key, row);
    }
  }

  const rows = [...byKey.values()].sort(
    (a, b) => (b.terminalBench ?? -1) - (a.terminalBench ?? -1) || (b.intelligenceIndex ?? -1) - (a.intelligenceIndex ?? -1),
  );
  return {
    source: {
      id: 'aa-models',
      name: 'Artificial Analysis Intelligence Index v5.1 (per-effort)',
      url,
      count: rows.length,
    },
    rows,
  };
}

async function fetchValsIndex() {
  const url = 'https://www.vals.ai/benchmarks/vals_index';
  const rows = [];
  let ok = false;
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) throw new Error(`Vals AI HTTP ${res.status}`);
    const html = await res.text();
    for (const m of html.matchAll(/props="([^"]+)"/g)) {
      const raw = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'");
      if (!raw.includes('regularLeaderboardItems')) continue;
      const parsed = JSON.parse(raw);
      const items = decodeAstro(parsed.regularLeaderboardItems) || [];
      for (const it of items) {
        if (!it?.model) continue;
        const sec = {};
        for (const s of it.sections || []) {
          if (s?.label) sec[String(s.label).toLowerCase()] = numOrNull(s.score, 1, 2);
        }
        rows.push({
          modelName: String(it.model),
          modelSlug: canonicalModelSlug(it.model),
          vendor: String(it.company || ''),
          valsIndex: numOrNull(it.accuracy, 1, 2),
          valsCoding: sec.coding ?? null,
          valsCostUsd: numOrNull(it.cost, 1, 4),
          valsLatencySec: numOrNull(it.latency, 1, 1),
        });
      }
      ok = true;
      break;
    }
  } catch (err) {
    console.error(`[warn] Vals AI fetch failed: ${err.message}`);
  }
  return {
    source: {
      id: 'vals-index',
      name: 'Vals Index v2.3',
      url,
      count: rows.length,
      ok,
    },
    rows,
  };
}

async function fetchCatalogPricing() {
  const catalog = {};
  const sources = [];

  // 1. models.dev (broadest official catalog including release_date & copilot models)
  const mdUrl = 'https://models.dev/api.json';
  try {
    const res = await fetch(mdUrl, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`models.dev HTTP ${res.status}`);
    const json = await res.json();
    const providerPriority = ['openai', 'anthropic', 'google', 'deepseek', 'xai', 'github-copilot'];
    let count = 0;
    for (const prov of providerPriority) {
      const pdata = json[prov];
      if (!pdata?.models) continue;
      for (const [mid, m] of Object.entries(pdata.models)) {
        const slug = canonicalModelSlug(mid, m.name || '');
        if (!slug) continue;
        const cost = m.cost || {};
        const inputPricePerM = numOrNull(cost.input, 1, 4);
        const outputPricePerM = numOrNull(cost.output, 1, 4);
        const existing = catalog[slug];
        if (!existing || (existing.inputPricePerM == null && inputPricePerM != null)) {
          catalog[slug] = {
            modelSlug: slug,
            name: String(m.name || mid),
            provider: prov,
            releaseDate: m.release_date || existing?.releaseDate || null,
            contextWindow: m.limit?.context ?? existing?.contextWindow ?? null,
            inputPricePerM: inputPricePerM ?? existing?.inputPricePerM ?? null,
            outputPricePerM: outputPricePerM ?? existing?.outputPricePerM ?? null,
            reasoning: Boolean(m.reasoning ?? existing?.reasoning),
            priceSource: 'models.dev',
          };
          count++;
        }
      }
    }
    sources.push({ id: 'models-dev', name: 'models.dev Official Pricing & Release Catalog', url: mdUrl, count, ok: true });
  } catch (err) {
    console.error(`[warn] models.dev fetch failed: ${err.message}`);
    sources.push({ id: 'models-dev', name: 'models.dev Official Pricing & Release Catalog', url: mdUrl, count: 0, ok: false, error: err.message });
  }

  // 2. OpenRouter fallback pricing
  const orUrl = 'https://openrouter.ai/api/v1/models';
  try {
    const res = await fetch(orUrl, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`OpenRouter HTTP ${res.status}`);
    const payload = await res.json();
    let count = 0;
    for (const m of payload.data || []) {
      const id = String(m.id || '');
      if (!id || id.includes(':')) continue;
      const slug = canonicalModelSlug(id, m.name || '');
      const p = m.pricing || {};
      const inM = numOrNull(Number(p.prompt || 0) * 1e6, 1, 4);
      const outM = numOrNull(Number(p.completion || 0) * 1e6, 1, 4);
      if ((inM ?? 0) <= 0 && (outM ?? 0) <= 0) continue;
      count++;
      if (!catalog[slug]) {
        catalog[slug] = {
          modelSlug: slug,
          name: String(m.name || id),
          provider: id.split('/')[0] || 'openrouter',
          releaseDate: null,
          contextWindow: m.context_length ?? null,
          inputPricePerM: inM,
          outputPricePerM: outM,
          reasoning: Boolean(m.supported_parameters?.includes?.('reasoning')),
          priceSource: 'openrouter',
        };
      } else if (catalog[slug].inputPricePerM == null && inM != null) {
        catalog[slug].inputPricePerM = inM;
        catalog[slug].outputPricePerM = outM;
        catalog[slug].priceSource = 'openrouter';
      }
    }
    sources.push({ id: 'openrouter', name: 'OpenRouter Models API', url: orUrl, count, ok: true });
  } catch (err) {
    console.error(`[warn] OpenRouter fetch failed: ${err.message}`);
    sources.push({ id: 'openrouter', name: 'OpenRouter Models API', url: orUrl, count: 0, ok: false, error: err.message });
  }

  return { sources, catalog };
}

async function main() {
  const syncedAt = new Date().toISOString();
  const [codingAgents, aaModels, vals, pricing] = await Promise.all([
    fetchCodingAgents(),
    fetchAAModelVariants(),
    fetchValsIndex(),
    fetchCatalogPricing(),
  ]);

  // Deduplicate Vals by canonical slug (keep best valsIndex)
  const valsBySlug = {};
  for (const r of vals.rows) {
    const prev = valsBySlug[r.modelSlug];
    if (!prev || (r.valsIndex ?? -1) > (prev.valsIndex ?? -1)) {
      valsBySlug[r.modelSlug] = r;
    }
  }

  const output = {
    schemaVersion: '0.1.0',
    syncedAt,
    sources: [
      { ...codingAgents.source, ok: true },
      { ...aaModels.source, ok: true },
      vals.source,
      ...pricing.sources,
    ],
    codingAgents: codingAgents.rows,
    modelVariants: aaModels.rows,
    valsBySlug,
    catalogBySlug: pricing.catalog,
  };

  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));

  console.log(
    JSON.stringify(
      {
        syncedAt,
        outPath: OUT_PATH,
        counts: {
          codingAgents: output.codingAgents.length,
          modelVariants: output.modelVariants.length,
          valsModels: Object.keys(output.valsBySlug).length,
          catalogModels: Object.keys(output.catalogBySlug).length,
        },
        sources: output.sources,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error('[error] sync-benchmarks failed:', err);
  process.exit(1);
});
