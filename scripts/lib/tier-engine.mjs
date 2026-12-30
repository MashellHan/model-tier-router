/**
 * Deterministic, evidence-backed coding model tiering engine.
 * Zero LLM guesswork: every placement is derived from public benchmark rows
 * (AA Coding Agents v2.1, AA Intelligence Index v5.1 per-effort, Vals Index v2.3,
 * models.dev/OpenRouter pricing) plus optional local model-bench evidence.
 */

import { compareVersions, numOrNull, parseModelFamily } from './normalize.mjs';

const EFFORT_RANK = {
  minimal: 1,
  none: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
  persistent: 7,
};

function buildLookupMaps(benchmarks) {
  const agentBySlugEffort = new Map();
  const agentBySlug = new Map();
  for (const row of benchmarks.codingAgents || []) {
    if (row.isRouter) continue;
    const key = `${row.modelSlug}::${row.effort}`;
    const list = agentBySlugEffort.get(key) || [];
    list.push(row);
    agentBySlugEffort.set(key, list);

    const sList = agentBySlug.get(row.modelSlug) || [];
    sList.push(row);
    agentBySlug.set(row.modelSlug, sList);
  }

  const variantBySlugEffort = new Map();
  const variantsBySlug = new Map();
  for (const row of benchmarks.modelVariants || []) {
    const key = `${row.modelSlug}::${row.effort}`;
    variantBySlugEffort.set(key, row);
    const list = variantsBySlug.get(row.modelSlug) || [];
    list.push(row);
    variantsBySlug.set(row.modelSlug, list);
  }

  return {
    agentBySlugEffort,
    agentBySlug,
    variantBySlugEffort,
    variantsBySlug,
    valsBySlug: benchmarks.valsBySlug || {},
    catalogBySlug: benchmarks.catalogBySlug || {},
  };
}

function pickBestAgentRow(rows, harnessFamily) {
  if (!rows || !rows.length) return null;
  const sameHarness = rows.filter((r) => r.harnessFamily === harnessFamily);
  const pool = sameHarness.length ? sameHarness : rows;
  return [...pool].sort((a, b) => (b.indexScore ?? -1) - (a.indexScore ?? -1))[0];
}

function isExcludedSlug(slug, patterns) {
  return patterns.some((re) => re.test(slug));
}

function computeCodingScore(agentRow, variantRow, valsRow, formula) {
  const agentIdx = agentRow?.indexScore ?? null;
  const tb = agentRow?.terminalBench ?? variantRow?.terminalBench ?? null;
  const fc = agentRow?.frontierCode ?? variantRow?.frontierCode ?? null;

  let modelCoding = null;
  if (tb != null && fc != null) {
    modelCoding = tb * formula.terminalBenchWeight + fc * formula.frontierCodeWeight;
  } else if (tb != null) {
    modelCoding = tb * 0.9;
  } else if (fc != null) {
    modelCoding = fc * 1.1;
  }

  let base = null;
  if (agentIdx != null && modelCoding != null) {
    base = agentIdx * formula.agentIndexWeight + modelCoding * formula.modelCodingWeight;
  } else if (agentIdx != null) {
    base = agentIdx;
  } else if (modelCoding != null) {
    base = modelCoding;
  }

  if (base == null) return null;

  const valsScore = valsRow?.valsCoding ?? valsRow?.valsIndex ?? null;
  const valsBonus =
    valsScore != null
      ? Math.min(formula.valsBonusMax, Math.max(0, ((valsScore - 55) / 25) * formula.valsBonusMax))
      : 0;
  return numOrNull(base + valsBonus, 1, 2);
}

/**
 * Expand local callable models into (candidate x effort) entries that have
 * public benchmark evidence (or mark once as local-bench-only / unranked).
 */
function buildEvaluatedEntries(benchmarks, localInventory, policy, options) {
  const catPolicy = policy.categories.coding;
  const excludePatterns = (catPolicy.excludeModelPatterns || []).map((p) => new RegExp(p, 'i'));
  const maps = buildLookupMaps(benchmarks);
  const localBenchBySlug = localInventory?.localBenchBySlug || {};

  const mode = options.mode || 'local';
  const requireAgentTools = options.requireAgentTools !== false;
  const billingMode = options.billingMode || 'subscription';
  const allowVariantFallback = Boolean(options.allowVariantFallback);

  const rawCandidates = [];
  if (mode === 'local' && localInventory?.candidates?.length) {
    for (const c of localInventory.candidates) {
      if (isExcludedSlug(c.modelSlug, excludePatterns)) continue;
      if (requireAgentTools && c.hasAgentTools === false) continue;
      if (isIncompatibleHarnessModel(c)) continue;
      rawCandidates.push(c);
    }
  } else {
    const slugs = new Set([...maps.agentBySlug.keys(), ...maps.variantsBySlug.keys()]);
    for (const slug of slugs) {
      if (isExcludedSlug(slug, excludePatterns)) continue;
      const efforts = new Set();
      for (const r of maps.agentBySlug.get(slug) || []) efforts.add(r.effort);
      for (const r of maps.variantsBySlug.get(slug) || []) efforts.add(r.effort);
      rawCandidates.push({
        source: 'global',
        instanceId: 'global',
        instanceName: 'Public Catalog',
        harnessFamily: 'generic',
        modelId: slug,
        label: slug,
        modelSlug: slug,
        routeId: 'public',
        routeLabel: 'Public',
        billing: 'api',
        supportsEffortParam: true,
        supportsVariants: false,
        hasAgentTools: true,
        supportedEfforts: [...efforts].filter((e) => e !== 'default'),
      });
    }
  }

  const evaluated = [];
  const unranked = [];

  for (const cand of rawCandidates) {
    const slug = cand.modelSlug;
    const catInfo = maps.catalogBySlug[slug] || null;
    const valsRow = maps.valsBySlug[slug] || null;
    const localBench = localBenchBySlug[slug] || null;

    const supported = new Set(cand.supportedEfforts || ['default']);
    const candidateEfforts = new Set();
    for (const r of maps.agentBySlug.get(slug) || []) {
      if (r.effort !== 'default' && (supported.has(r.effort) || supported.has('default'))) {
        candidateEfforts.add(r.effort);
      }
    }
    for (const r of maps.variantsBySlug.get(slug) || []) {
      if (r.effort !== 'default' && (supported.has(r.effort) || supported.has('default'))) {
        candidateEfforts.add(r.effort);
      }
    }

    const effortControl = cand.supportsEffortParam
      ? 'effort'
      : cand.supportsVariants
        ? 'variant-only'
        : 'fixed';

    let matchedAnyPublic = false;
    const distinctBenchmarkedEfforts = [...candidateEfforts].filter(
      (e) => e !== 'persistent' && e !== 'none' && e !== 'minimal',
    );

    for (const effort of distinctBenchmarkedEfforts) {
      const agentRow = pickBestAgentRow(maps.agentBySlugEffort.get(`${slug}::${effort}`), cand.harnessFamily);
      const variantRow = maps.variantBySlugEffort.get(`${slug}::${effort}`) || null;
      const codingScore = computeCodingScore(agentRow, variantRow, valsRow, catPolicy.scoreFormula);
      if (codingScore == null) continue;

      matchedAnyPublic = true;
      const inputPricePerM = variantRow?.inputPricePerM ?? catInfo?.inputPricePerM ?? null;
      const outputPricePerM = variantRow?.outputPricePerM ?? catInfo?.outputPricePerM ?? null;
      const blendedPricePerM =
        inputPricePerM != null && outputPricePerM != null
          ? numOrNull((inputPricePerM + outputPricePerM * 3) / 4, 1, 3)
          : null;

      const tb = agentRow?.terminalBench ?? variantRow?.terminalBench ?? null;
      const fc = agentRow?.frontierCode ?? variantRow?.frontierCode ?? null;
      const localEffortPerf = localBench?.localPerfByEffort?.[effort] || null;
      // When AA doesn't publish TTFA for a model, use local measured TTFA as a conservative lower bound
      const ttfaSec = variantRow?.ttfaSec ?? localEffortPerf?.ttfatSec ?? localBench?.localTtfatSec ?? null;
      const outputSpeedTps = variantRow?.outputSpeedTps ?? localEffortPerf?.tps ?? localBench?.localTps ?? null;
      const wallTimeMin = agentRow?.wallTimeMin ?? null;
      const costPerTaskUsd = agentRow?.costPerTaskUsd ?? null;

      const evidenceSources = [];
      if (agentRow) evidenceSources.push(`AA Coding Agents v2.1 (${agentRow.agentName})`);
      if (variantRow && (variantRow.terminalBench != null || variantRow.frontierCode != null || variantRow.outputSpeedTps != null)) {
        evidenceSources.push('AA Models v5.1');
      }
      if (valsRow) evidenceSources.push('Vals Index v2.3');
      if (localBench?.localRubricScore != null || localBench?.localTps != null) {
        evidenceSources.push('Local Model Bench');
      }

      evaluated.push({
        key: `${cand.instanceId}::${cand.modelId}::${effort}`,
        instanceId: cand.instanceId,
        instanceName: cand.instanceName,
        modelId: cand.modelId,
        label: cand.label,
        modelSlug: slug,
        effort,
        benchmarkedAtEffort: effort,
        benchmarkedEffortCount: distinctBenchmarkedEfforts.length,
        effortControl,
        harnessFamily: cand.harnessFamily,
        harnessExactMatch: Boolean(agentRow && agentRow.harnessFamily === cand.harnessFamily),
        routeLabel: cand.routeLabel,
        billing: cand.billing,
        billingMode,
        releaseDate: catInfo?.releaseDate || null,
        evidenceLevel: agentRow ? 'public-agent-benchmark' : 'public-model-benchmark',
        evidenceSources,
        metrics: {
          codingScore,
          agentIndex: agentRow?.indexScore ?? null,
          terminalBench: tb,
          frontierCode: fc,
          sweAtlasQna: agentRow?.sweAtlasQna ?? null,
          valsCoding: valsRow?.valsCoding ?? null,
          valsIndex: valsRow?.valsIndex ?? null,
          intelligenceIndex: variantRow?.intelligenceIndex ?? null,
          wallTimeMin,
          costPerTaskUsd,
          ttfaSec,
          outputSpeedTps,
          inputPricePerM,
          outputPricePerM,
          blendedPricePerM,
          localTps: localBench?.localTps ?? null,
          localTtfatSec: localBench?.localTtfatSec ?? null,
          localRubricScore: localBench?.localRubricScore ?? null,
          localPassRatePct: localBench?.localPassRatePct ?? null,
        },
        modelSelection: cand.supportsEffortParam
          ? { instanceId: cand.instanceId, model: cand.modelId, effort }
          : cand.instanceId === 'antigravity' && cand.supportsVariants
            ? { instanceId: cand.instanceId, model: `${cand.modelId}-${effort}` }
            : { instanceId: cand.instanceId, model: cand.modelId, variant: effort },
        startThreadCompatible:
          cand.supportsEffortParam ||
          (cand.instanceId === 'antigravity' && cand.supportsVariants) ||
          allowVariantFallback,
        hasAgentTools: cand.hasAgentTools !== false,
      });
    }

    if (!matchedAnyPublic) {
      const hasLocalRubric = localBench?.localRubricScore != null;
      unranked.push({
        instanceId: cand.instanceId,
        instanceName: cand.instanceName,
        modelId: cand.modelId,
        label: cand.label,
        modelSlug: slug,
        effortControl,
        releaseDate: catInfo?.releaseDate || null,
        evidenceLevel: hasLocalRubric ? 'local-bench-only' : 'unranked',
        reason: hasLocalRubric
          ? 'No public AA/Vals coding score yet; has local model-bench rubric/perf evidence.'
          : 'No public AA/Vals coding benchmark score found.',
        metrics: {
          inputPricePerM: catInfo?.inputPricePerM ?? null,
          outputPricePerM: catInfo?.outputPricePerM ?? null,
          localTps: localBench?.localTps ?? null,
          localTtfatSec: localBench?.localTtfatSec ?? null,
          localRubricScore: localBench?.localRubricScore ?? null,
          localPassRatePct: localBench?.localPassRatePct ?? null,
        },
      });
    }
  }

  return { evaluated, unranked };
}

function instancePreferenceScore(entry) {
  const isGemini = String(entry.modelSlug || '').startsWith('gemini-');
  const id = entry.instanceId;
  if (isGemini) {
    // Gemini driver priority: antigravity (agy) > freehand > opencodeGo > pi > others
    if (id === 'antigravity') return 50;
    if (id === 'freehand') return 40;
    if (id === 'opencodeGo') return 30;
    if (id === 'pi') return 20;
    if (id === 'githubCopilot') return 10;
    return 5;
  }
  if (id === 'codex') return 50;
  if (id === 'pi') return 40;
  if (id === 'antigravity') return 30;
  if (id === 'opencodeGo') return 25;
  if (id === 'freehand') return 20;
  if (id === 'githubCopilot') return 15;
  return 5;
}

function dedupeByModelEffort(entries) {
  const best = new Map();
  for (const e of entries) {
    const k = `${e.modelSlug}::${e.effort}`;
    const prev = best.get(k);
    const rank = (x) =>
      (x.hasAgentTools !== false ? 200 : 0) +
      (x.startThreadCompatible ? 100 : 0) +
      instancePreferenceScore(x) +
      (x.harnessExactMatch ? 5 : 0);
    if (!prev || rank(e) > rank(prev)) {
      const alts = prev
        ? [...(prev.alternates || []), { instanceId: prev.instanceId, modelId: prev.modelId, effortControl: prev.effortControl, hasAgentTools: prev.hasAgentTools }]
        : [];
      best.set(k, { ...e, alternates: alts });
    } else {
      prev.alternates = [...(prev.alternates || []), { instanceId: e.instanceId, modelId: e.modelId, effortControl: e.effortControl, hasAgentTools: e.hasAgentTools }];
    }
  }
  // Keep alternates sorted in the same preference order so callers see agy -> freehand -> opencodeGo -> pi
  for (const item of best.values()) {
    if (item.alternates?.length) {
      item.alternates.sort(
        (a, b) =>
          instancePreferenceScore({ modelSlug: item.modelSlug, instanceId: b.instanceId }) -
          instancePreferenceScore({ modelSlug: item.modelSlug, instanceId: a.instanceId }),
      );
    }
  }
  return [...best.values()];
}

/**
 * Automatically prune older generations within the same model family (e.g., gpt-6.2-astra
 * when gpt-6.3-astra is available, gpt-6.1-sol when gpt-6.2-sol is available, mai-code-2
 * when mai-code-2.1 is available) unless the older model beats the newer one by a margin.
 */
function pruneSupersededGenerations(entries, freshnessPolicy) {
  if (!freshnessPolicy?.pruneSupersededInFamily) {
    return { active: entries, superseded: [] };
  }
  const margin = freshnessPolicy.keepOlderIfBeatsLatestByPoints ?? 3.0;

  // Group best coding score per slug and identify latest version per family
  const slugBestScore = new Map();
  const familySlugs = new Map();
  for (const e of entries) {
    const prev = slugBestScore.get(e.modelSlug) ?? -1;
    if ((e.metrics.codingScore ?? -1) > prev) {
      slugBestScore.set(e.modelSlug, e.metrics.codingScore ?? -1);
    }
    const { family, version } = parseModelFamily(e.modelSlug);
    const famMap = familySlugs.get(family) || new Map();
    famMap.set(e.modelSlug, version);
    familySlugs.set(family, famMap);
  }

  const supersededMap = new Map(); // slug -> { supersededBy, family }
  for (const [family, slugMap] of familySlugs.entries()) {
    if (slugMap.size <= 1) continue;
    const sortedSlugs = [...slugMap.entries()].sort((a, b) => compareVersions(b[1], a[1]));
    const [latestSlug] = sortedSlugs[0];
    const latestScore = slugBestScore.get(latestSlug) ?? -1;
    for (let i = 1; i < sortedSlugs.length; i++) {
      const [olderSlug] = sortedSlugs[i];
      const olderScore = slugBestScore.get(olderSlug) ?? -1;
      if (olderScore < latestScore + margin) {
        supersededMap.set(olderSlug, {
          modelSlug: olderSlug,
          family,
          supersededBy: latestSlug,
          bestCodingScore: olderScore >= 0 ? olderScore : null,
          latestCodingScore: latestScore >= 0 ? latestScore : null,
        });
      }
    }
  }

  const active = entries.filter((e) => !supersededMap.has(e.modelSlug));
  return { active, superseded: [...supersededMap.values()] };
}

function sortTierEntries(entries, sortBy, billingMode) {
  const speedUtility = (e) => {
    const m = e.metrics;
    const ttfaPenalty = m.ttfaSec != null ? Math.min(m.ttfaSec, 90) / 90 : 0.3;
    const wallPenalty = m.wallTimeMin != null ? Math.min(m.wallTimeMin, 35) / 35 : 0.35;
    const tpsBonus = m.outputSpeedTps != null ? Math.min(m.outputSpeedTps, 240) / 240 : 0.25;
    return tpsBonus * 0.4 - ttfaPenalty * 0.35 - wallPenalty * 0.35;
  };

  const costUtility = (e) => {
    const m = e.metrics;
    if (m.costPerTaskUsd != null) {
      // $0.50/task -> ~0.92, $2.25/task -> ~0.62, $6/task -> 0.0
      return Math.max(0, 1 - Math.min(m.costPerTaskUsd, 6) / 6);
    }
    if (m.blendedPricePerM != null) {
      return Math.max(0, 1 - Math.min(m.blendedPricePerM, 25) / 25);
    }
    return 0.4;
  };

  return [...entries].sort((a, b) => {
    if (sortBy === 'capability_first') {
      return (
        (b.metrics.codingScore ?? -1) - (a.metrics.codingScore ?? -1) ||
        (b.metrics.terminalBench ?? -1) - (a.metrics.terminalBench ?? -1) ||
        (b.metrics.frontierCode ?? -1) - (a.metrics.frontierCode ?? -1)
      );
    }
    if (sortBy === 'balanced') {
      const costWeight = billingMode === 'api' ? 6 : 2.5;
      const scoreA = (a.metrics.codingScore ?? 0) + speedUtility(a) * 8 + costUtility(a) * costWeight;
      const scoreB = (b.metrics.codingScore ?? 0) + speedUtility(b) * 8 + costUtility(b) * costWeight;
      return scoreB - scoreA;
    }
    // speed_first (Quick tier): prioritize real responsiveness (TTFA + throughput + wall time)
    // alongside coding score and cost efficiency.
    const quickSpeed = (e) => {
      const m = e.metrics;
      const tpsBonus = m.outputSpeedTps != null ? Math.min(m.outputSpeedTps, 240) / 240 : 0.25;
      const ttfaPenalty = m.ttfaSec != null ? Math.min(m.ttfaSec, 40) / 40 : 0.55;
      const wallPenalty = e.effortNote ? 0.55 : m.wallTimeMin != null ? Math.min(m.wallTimeMin, 30) / 30 : 0.4;
      return tpsBonus * 0.55 - ttfaPenalty * 0.55 - wallPenalty * 0.35;
    };
    const costWeight = billingMode === 'api' ? 12 : 6;
    const scoreA = (a.metrics.codingScore ?? 0) * 0.45 + quickSpeed(a) * 24 + costUtility(a) * costWeight;
    const scoreB = (b.metrics.codingScore ?? 0) * 0.45 + quickSpeed(b) * 24 + costUtility(b) * costWeight;
    return scoreB - scoreA;
  });
}

function evaluateTierMatch(entry, rules, topCoding) {
  const m = entry.metrics;
  if (m.codingScore == null) return null;
  if (rules.minRatioOfTopCoding != null && m.codingScore < topCoding * rules.minRatioOfTopCoding) return null;
  if (rules.minTerminalBench != null && (m.terminalBench == null || m.terminalBench < rules.minTerminalBench)) return null;
  if (rules.minFrontierCode != null && (m.frontierCode == null || m.frontierCode < rules.minFrontierCode)) return null;
  if (rules.minOutputSpeedTps != null && m.outputSpeedTps != null && m.outputSpeedTps < rules.minOutputSpeedTps) return null;
  if (rules.maxBlendedPricePerM != null && m.blendedPricePerM != null && m.blendedPricePerM > rules.maxBlendedPricePerM) return null;

  if (rules.minEffort != null) {
    const rank = EFFORT_RANK[entry.effort] ?? 0;
    const minRank = EFFORT_RANK[rules.minEffort] ?? 0;
    if (rank < minRank) return null;
  }

  // Check if model qualifies via single-effort fast-pass (e.g., AA only benchmarked `max`
  // for an ultra-cheap, high-throughput coding model like MAI Code 2.1: $0.52/task, 153 tok/s).
  const fastPass = rules.allowSingleEffortCostFastPass;
  const effortRank = EFFORT_RANK[entry.effort] ?? 99;
  const maxEffortRank = rules.maxEffort != null ? EFFORT_RANK[rules.maxEffort] ?? 99 : 99;

  const violatesEffort = effortRank > maxEffortRank;
  const violatesWall = rules.maxWallTimeMin != null && m.wallTimeMin != null && m.wallTimeMin > rules.maxWallTimeMin;
  const violatesTtfa = rules.maxTtfaSec != null && m.ttfaSec != null && m.ttfaSec > rules.maxTtfaSec;

  if (violatesEffort || violatesWall || violatesTtfa) {
    if (
      fastPass &&
      entry.benchmarkedEffortCount === 1 &&
      !violatesTtfa &&
      m.costPerTaskUsd != null &&
      m.costPerTaskUsd <= fastPass.maxCostPerTaskUsd &&
      m.outputSpeedTps != null &&
      m.outputSpeedTps >= fastPass.minOutputSpeedTps
    ) {
      const recEffort = fastPass.recommendedEffort || 'high';
      return {
        ...entry,
        key: `${entry.instanceId}::${entry.modelId}::${recEffort}`,
        effort: recEffort,
        benchmarkedAtEffort: entry.effort,
        effortNote: `Public benchmark published at (${entry.effort}) only ($${m.costPerTaskUsd}/task, ${m.outputSpeedTps} tok/s); routed at (${recEffort}).`,
        modelSelection:
          entry.effortControl === 'effort'
            ? { instanceId: entry.instanceId, model: entry.modelId, effort: recEffort }
            : { instanceId: entry.instanceId, model: entry.modelId, variant: recEffort },
      };
    }
    return null;
  }

  return entry;
}

function isIncompatibleHarnessModel(cand) {
  const inst = String(cand?.instanceId || '').toLowerCase();
  const slug = String(cand?.modelSlug || cand?.modelId || '').toLowerCase();
  // Codex cannot convert tool schemas for Gemini models; use antigravity or opencodeGo for Gemini.
  return inst === 'codex' && slug.includes('gemini');
}

export function rankCodingTiers(benchmarks, localInventory, policy, options = {}) {
  const billingMode = options.billingMode || 'subscription';
  const overrides = options.overrides || null;
  const catPolicy = policy.categories.coding;
  const { evaluated: rawEvaluated, unranked: rawUnranked } = buildEvaluatedEntries(
    benchmarks,
    localInventory,
    policy,
    { ...options, billingMode },
  );

  const excludedOverrideSlugs = new Set((overrides?.excludeModels || []).map((s) => String(s).toLowerCase()));
  const filteredEvaluated = excludedOverrideSlugs.size
    ? rawEvaluated.filter((e) => !excludedOverrideSlugs.has(e.modelSlug))
    : rawEvaluated;

  const deduped = dedupeByModelEffort(filteredEvaluated);
  const { active: evaluated, superseded } = pruneSupersededGenerations(deduped, catPolicy.freshness);
  const topCoding = evaluated.reduce((mx, e) => Math.max(mx, e.metrics.codingScore ?? 0), 0);

  // Dedupe unranked by modelSlug, excluding slugs that already matched public benchmarks
  const allPublicSlugs = new Set(deduped.map((e) => e.modelSlug));
  const unrankedMap = new Map();
  for (const u of rawUnranked) {
    if (allPublicSlugs.has(u.modelSlug)) continue;
    const prev = unrankedMap.get(u.modelSlug);
    if (!prev || (u.effortControl === 'effort' && prev.effortControl !== 'effort')) {
      unrankedMap.set(u.modelSlug, u);
    }
  }
  const unranked = [...unrankedMap.values()].sort(
    (a, b) => (b.metrics.localRubricScore ?? -1) - (a.metrics.localRubricScore ?? -1),
  );

  const tiers = {};
  for (const tierDef of catPolicy.tiers) {
    const matched = [];
    for (const e of evaluated) {
      const mEntry = evaluateTierMatch(e, tierDef.rules, topCoding);
      if (mEntry) matched.push(mEntry);
    }
    const sorted = sortTierEntries(matched, tierDef.sortBy, billingMode);

    const maxPerModel = tierDef.maxEntriesPerModel ?? 1;
    const countByModel = new Map();
    const recommendations = [];
    for (const item of sorted) {
      // Avoid cluttering Frontier with a weaker effort of a model that is already a Standard-tier variant
      if (tierDef.id === 'frontier' && countByModel.get(item.modelSlug) >= 1) {
        const isHeavyweight =
          (item.metrics.blendedPricePerM != null && item.metrics.blendedPricePerM > 20) ||
          (item.metrics.outputSpeedTps != null && item.metrics.outputSpeedTps < 60);
        if (!isHeavyweight) continue;
      }
      const c = countByModel.get(item.modelSlug) || 0;
      if (c >= maxPerModel) continue;
      countByModel.set(item.modelSlug, c + 1);
      recommendations.push(item);
    }

    const primary = recommendations.find((r) => r.startThreadCompatible) || recommendations[0] || null;
    tiers[tierDef.id] = {
      id: tierDef.id,
      label: tierDef.label,
      intent: tierDef.intent,
      rules: tierDef.rules,
      primary,
      recommendations: recommendations.slice(0, 6),
      allQualifiedCount: sorted.length,
    };
  }

  // Keep Standard and Quick distinct: if an exact (modelSlug, effort) qualifies for Quick
  // and is NOT Standard's #1 highest-ranked entry, remove that exact duplicate from Standard.
  if (catPolicy.dedupeQuickExactVariantsFromStandard && tiers.standard && tiers.quick) {
    const quickExactKeys = new Set(tiers.quick.recommendations.map((r) => `${r.modelSlug}::${r.effort}`));
    const stdPrimaryKey = tiers.standard.primary ? `${tiers.standard.primary.modelSlug}::${tiers.standard.primary.effort}` : null;
    const filteredStd = tiers.standard.recommendations.filter((r) => {
      const k = `${r.modelSlug}::${r.effort}`;
      if (!quickExactKeys.has(k)) return true;
      return k === stdPrimaryKey;
    });
    if (filteredStd.length > 0) {
      tiers.standard.recommendations = filteredStd;
      tiers.standard.primary = filteredStd.find((r) => r.startThreadCompatible) || filteredStd[0] || null;
    }
  }

  // Apply explicit user local overrides (ordered tier preference or primary pin) without altering benchmark scores.
  const appliedOverrides = [];
  if (overrides?.pinOrder && typeof overrides.pinOrder === 'object') {
    for (const [tierId, list] of Object.entries(overrides.pinOrder)) {
      const tier = tiers[tierId];
      if (!tier || !Array.isArray(list)) continue;
      const promoted = [];
      for (const pin of list) {
        if (!pin?.modelSlug) continue;
        const targetSlug = String(pin.modelSlug).toLowerCase();
        const targetEffort = pin.effort ? String(pin.effort).toLowerCase() : null;
        const idx = tier.recommendations.findIndex(
          (r) => r.modelSlug === targetSlug && (!targetEffort || r.effort === targetEffort),
        );
        if (idx >= 0) {
          const [picked] = tier.recommendations.splice(idx, 1);
          const note = pin.reason
            ? `Pinned via local overrides (${pin.reason})`
            : 'Pinned via local overrides.json';
          promoted.push({ ...picked, overrideNote: note });
          appliedOverrides.push({ tier: tierId, modelSlug: picked.modelSlug, effort: picked.effort, rank: promoted.length, reason: pin.reason || null });
        }
      }
      if (promoted.length) {
        tier.recommendations = [...promoted, ...tier.recommendations];
        tier.primary = tier.recommendations.find((r) => r.startThreadCompatible) || tier.recommendations[0] || null;
      }
    }
  }
  if (overrides?.pinPrimary && typeof overrides.pinPrimary === 'object') {
    for (const [tierId, pin] of Object.entries(overrides.pinPrimary)) {
      const tier = tiers[tierId];
      if (!tier || !pin?.modelSlug) continue;
      const targetSlug = String(pin.modelSlug).toLowerCase();
      const targetEffort = pin.effort ? String(pin.effort).toLowerCase() : null;
      const idx = tier.recommendations.findIndex(
        (r) => r.modelSlug === targetSlug && (!targetEffort || r.effort === targetEffort),
      );
      if (idx >= 0) {
        const [picked] = tier.recommendations.splice(idx, 1);
        const note = pin.reason
          ? `Pinned via local overrides (${pin.reason})`
          : 'Pinned as primary via local overrides.json';
        const pinnedItem = { ...picked, overrideNote: note };
        tier.recommendations.unshift(pinnedItem);
        tier.primary = pinnedItem;
        appliedOverrides.push({ tier: tierId, modelSlug: picked.modelSlug, effort: picked.effort, reason: pin.reason || null });
      }
    }
  }

  const quickFloor = catPolicy.tiers.find((t) => t.id === 'quick')?.rules || {};
  const belowFloor = [];
  const seenBelow = new Set();
  const minQuickRatio = quickFloor.minRatioOfTopCoding ?? 0;
  for (const e of [...evaluated].sort((a, b) => (b.metrics.codingScore ?? -1) - (a.metrics.codingScore ?? -1))) {
    if (seenBelow.has(e.modelSlug)) continue;
    const qualifiedAny = Object.values(tiers).some((t) => t.recommendations.some((r) => r.modelSlug === e.modelSlug));
    if (qualifiedAny) continue;
    seenBelow.add(e.modelSlug);
    const m = e.metrics;
    const reasons = [];
    if (m.terminalBench == null || m.terminalBench < (quickFloor.minTerminalBench ?? 0)) {
      reasons.push(`TB ${m.terminalBench ?? '-'}% < ${quickFloor.minTerminalBench}%`);
    }
    if (m.frontierCode == null || m.frontierCode < (quickFloor.minFrontierCode ?? 0)) {
      reasons.push(`FC2 ${m.frontierCode ?? '-'}% < ${quickFloor.minFrontierCode}%`);
    }
    if (m.codingScore < topCoding * minQuickRatio) {
      reasons.push(`score ${m.codingScore} < ${(topCoding * minQuickRatio).toFixed(1)}`);
    }
    if (!reasons.length) {
      reasons.push(
        `Below Frontier score (${(topCoding * (catPolicy.tiers[0].rules.minRatioOfTopCoding ?? 0.9)).toFixed(1)}) and exceeded Standard/Quick latency or price cap (wall=${m.wallTimeMin ?? '-'}m, TTFA=${m.ttfaSec ?? '-'}s)`,
      );
    }
    belowFloor.push({
      modelSlug: e.modelSlug,
      bestEffort: e.effort,
      codingScore: m.codingScore,
      terminalBench: m.terminalBench,
      frontierCode: m.frontierCode,
      wallTimeMin: m.wallTimeMin,
      ttfaSec: m.ttfaSec,
      reason: reasons.join('; '),
    });
  }

  return {
    schemaVersion: '0.1.0',
    category: 'coding',
    generatedAt: new Date().toISOString(),
    benchmarkSyncedAt: benchmarks.syncedAt,
    localProbedAt: localInventory?.probedAt || null,
    mode: options.mode || 'local',
    billingMode,
    topCodingScore: topCoding,
    sources: benchmarks.sources || [],
    appliedOverrides,
    tiers,
    superseded,
    localBenchOnly: unranked.filter((u) => u.evidenceLevel === 'local-bench-only'),
    belowFloor,
    unranked: unranked.filter((u) => u.evidenceLevel === 'unranked'),
    effortOrder: EFFORT_RANK,
  };
}
