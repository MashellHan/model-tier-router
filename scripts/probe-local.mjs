#!/usr/bin/env node
/**
 * Read-only probe of locally available agent runtimes / models and optional local
 * model-bench measurements (perf_runs.json + rubric_scores.json).
 *
 * Supported discovery adapters (all strictly read-only):
 *   1. OpenMausBot local API   (default http://127.0.0.1:8799/api/instances, or --mausbot-url)
 *   2. OpenAI-compatible /v1/models endpoint (optional --openai-url / OPENAI_COMPAT_BASE_URL)
 *   3. Local model-bench JSON directory (optional --local-bench-dir, auto-detected if present)
 *   4. Static JSON file (--from-file) for CI or custom setups
 *
 * Usage:
 *   node scripts/probe-local.mjs [--mausbot-url http://127.0.0.1:8799] [--local-bench-dir /path] [--out data/local-inventory.json]
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalModelSlug, normEffort, normHarnessFamily, numOrNull } from './lib/normalize.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function getArg(flag, fallback = null) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : fallback;
}

const OUT_PATH = resolve(getArg('--out', join(ROOT, 'data/local-inventory.json')));
const MAUSBOT_URL = getArg('--mausbot-url', process.env.MAUSBOT_URL || 'http://127.0.0.1:8799');
const OPENAI_URL = getArg('--openai-url', process.env.OPENAI_COMPAT_BASE_URL || null);
const FROM_FILE = getArg('--from-file', null);
const EXPLICIT_BENCH_DIR = getArg('--local-bench-dir', process.env.MODEL_BENCH_DIR || null);

function detectLocalBenchDir() {
  if (EXPLICIT_BENCH_DIR && existsSync(EXPLICIT_BENCH_DIR)) return resolve(EXPLICIT_BENCH_DIR);
  const wsRoot = join(homedir(), '.openmausbot', 'workspaces');
  if (!existsSync(wsRoot)) return null;
  try {
    for (const entry of readdirSync(wsRoot)) {
      const candidate = join(wsRoot, entry, 'model-bench');
      if (existsSync(join(candidate, 'perf_runs.json')) || existsSync(join(candidate, 'rubric_scores.json'))) {
        return candidate;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function loadLocalBenchEvidence(benchDir) {
  if (!benchDir) return { dir: null, bySlug: {} };
  const bySlug = {};

  const perfPath = join(benchDir, 'perf_runs.json');
  if (existsSync(perfPath)) {
    try {
      const runs = JSON.parse(readFileSync(perfPath, 'utf8'));
      const grouped = new Map();
      for (const r of runs) {
        if (!r?.ok) continue;
        const slug = canonicalModelSlug(r.model_id);
        if (!slug) continue;
        const arr = grouped.get(slug) || [];
        arr.push(r);
        grouped.set(slug, arr);
      }
      for (const [slug, arr] of grouped.entries()) {
        // Prefer code probes when available, otherwise all ok probes
        const codeRuns = arr.filter((x) => x.probe_kind === 'code');
        const chosen = codeRuns.length ? codeRuns : arr;
        const avg = (fn) => {
          const vals = chosen.map(fn).filter((x) => typeof x === 'number' && Number.isFinite(x));
          if (!vals.length) return null;
          return vals.reduce((a, b) => a + b, 0) / vals.length;
        };
        // Also keep per-effort perf so low-effort probes never leak onto high/max efforts
        const perfByEffort = {};
        for (const r of chosen) {
          const eff = normEffort(r.effort);
          const list = perfByEffort[eff] || [];
          list.push(r);
          perfByEffort[eff] = list;
        }
        const byEffortSummary = {};
        for (const [eff, list] of Object.entries(perfByEffort)) {
          const eAvg = (fn) => {
            const vals = list.map(fn).filter((x) => typeof x === 'number' && Number.isFinite(x));
            return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
          };
          byEffortSummary[eff] = {
            tps: numOrNull(eAvg((x) => x.tps), 1, 1),
            ttfatSec: numOrNull(eAvg((x) => x.ttfat_ms), 1 / 1000, 2),
            ttftSec: numOrNull(eAvg((x) => x.ttft_ms), 1 / 1000, 2),
          };
        }
        bySlug[slug] = {
          ...(bySlug[slug] || {}),
          localTps: numOrNull(avg((x) => x.tps), 1, 1),
          localTtfatSec: numOrNull(avg((x) => x.ttfat_ms), 1 / 1000, 2),
          localTtftSec: numOrNull(avg((x) => x.ttft_ms), 1 / 1000, 2),
          localPerfByEffort: byEffortSummary,
          localPerfSamples: chosen.length,
          localPerfRunAt: chosen[0]?.run_at || null,
        };
      }
    } catch (err) {
      console.error(`[warn] failed to read ${perfPath}: ${err.message}`);
    }
  }

  const rubricPath = join(benchDir, 'rubric_scores.json');
  if (existsSync(rubricPath)) {
    try {
      const rubrics = JSON.parse(readFileSync(rubricPath, 'utf8'));
      for (const r of rubrics) {
        const slug = canonicalModelSlug(r.model_id);
        if (!slug) continue;
        const prev = bySlug[slug];
        if (!prev?.localRubricRunAt || String(r.run_at || '') >= String(prev.localRubricRunAt)) {
          bySlug[slug] = {
            ...(bySlug[slug] || {}),
            localRubricScore: numOrNull(r.total_score, 1, 1),
            localPassRatePct: numOrNull(r.pass_rate, 1, 1),
            localSelfTestRatePct: numOrNull(r.self_test_rate, 1, 1),
            localRubricSuite: r.suite_id || null,
            localRubricRunAt: r.run_at || null,
          };
        }
      }
    } catch (err) {
      console.error(`[warn] failed to read ${rubricPath}: ${err.message}`);
    }
  }

  return { dir: benchDir, bySlug };
}

function isOptionCallable(inst, opt) {
  if (opt?.protocolUnsupported === true) return false;
  // OpenMausBot Codex driver cannot convert tool schemas for Gemini models routed via local proxies (e.g. raven::gemini-4-*).
  // Route Gemini models through antigravity / opencodeGo instead of codex.
  if (inst?.instanceId === 'codex' && /gemini/i.test(String(opt?.id || '') + ' ' + String(opt?.label || ''))) {
    return false;
  }
  const routeId = String(opt?.providerRoute?.id || '');
  const isConfiguredCustomRoute = routeId.startsWith('configured:') || Boolean(opt?.custom);
  if (inst.snapshot?.authenticated) return true;
  // Unauthenticated native CLI (e.g. Codex without OpenAI OAuth) can still invoke configured local proxies like Raven
  return isConfiguredCustomRoute;
}

function extractSupportedEfforts(inst, opt) {
  if (Array.isArray(opt.variants) && opt.variants.length > 0) {
    return [...new Set(opt.variants.map((v) => normEffort(v.id || v.label)).filter((e) => e !== 'default'))];
  }
  const caps = inst.capabilities || {};
  if (Array.isArray(caps.effortLevels) && caps.effortLevels.length > 0) {
    return [...new Set(caps.effortLevels.map((e) => normEffort(e)).filter((e) => e !== 'default'))];
  }
  return ['default'];
}

async function probeMausBot(baseUrl) {
  const url = `${baseUrl.replace(/\/$/, '')}/api/instances`;
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`MausBot ${url} HTTP ${res.status}`);
  const payload = await res.json();
  const instances = Array.isArray(payload.instances) ? payload.instances : [];
  const candidates = [];
  const instanceSummaries = [];

  for (const inst of instances) {
    if (inst.snapshot?.state !== 'available') continue;
    const opts = inst.models?.options || [];
    const caps = inst.capabilities || {};
    const supportsEffortParam = Array.isArray(caps.effortLevels) && caps.effortLevels.length > 0;
    const supportsVariants = Boolean(caps.modelVariants);
    const hasAgentTools = Boolean(caps.computerMcp || caps.agentsMcp || caps.localComputerMcp);

    let callableCount = 0;
    for (const opt of opts) {
      const callable = isOptionCallable(inst, opt);
      if (!callable) continue;
      callableCount++;
      const modelSlug = canonicalModelSlug(opt.id, opt.label || '');
      const efforts = extractSupportedEfforts(inst, opt);
      candidates.push({
        source: 'mausbot',
        instanceId: inst.instanceId,
        instanceName: inst.displayName || inst.instanceId,
        driverKind: inst.driverKind || '',
        harnessFamily: normHarnessFamily(inst.instanceId),
        modelId: opt.id,
        label: opt.label || opt.id,
        modelSlug,
        routeId: opt.providerRoute?.id || 'default',
        routeLabel: opt.providerRoute?.label || '',
        billing: inst.snapshot?.billing || (inst.instanceId === 'githubCopilot' || inst.instanceId === 'antigravity' ? 'subscription' : 'proxy'),
        supportsEffortParam,
        supportsVariants,
        hasAgentTools,
        supportedEfforts: efforts,
      });
    }

    instanceSummaries.push({
      instanceId: inst.instanceId,
      displayName: inst.displayName || inst.instanceId,
      authenticated: Boolean(inst.snapshot?.authenticated),
      totalOptions: opts.length,
      callableOptions: callableCount,
      supportsEffortParam,
      supportsVariants,
      hasAgentTools,
    });
  }

  return { adapter: 'mausbot', url, instanceSummaries, candidates };
}

async function probeOpenAICompat(baseUrl) {
  const url = `${baseUrl.replace(/\/$/, '')}/models`;
  const headers = {};
  if (process.env.OPENAI_COMPAT_API_KEY) {
    headers.Authorization = `Bearer ${process.env.OPENAI_COMPAT_API_KEY}`;
  }
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`OpenAI-compat ${url} HTTP ${res.status}`);
  const payload = await res.json();
  const data = Array.isArray(payload.data) ? payload.data : [];
  const candidates = data.map((m) => ({
    source: 'openai-compat',
    instanceId: 'openai-compat',
    instanceName: baseUrl,
    driverKind: 'openai-compat',
    harnessFamily: 'generic',
    modelId: m.id,
    label: m.id,
    modelSlug: canonicalModelSlug(m.id),
    routeId: baseUrl,
    routeLabel: baseUrl,
    billing: 'api',
    supportsEffortParam: true,
    supportsVariants: false,
    hasAgentTools: true,
    supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  }));
  return { adapter: 'openai-compat', url, instanceSummaries: [], candidates };
}

async function main() {
  const probedAt = new Date().toISOString();
  let discovery = { adapter: 'none', url: null, instanceSummaries: [], candidates: [] };

  if (FROM_FILE) {
    const raw = JSON.parse(readFileSync(resolve(FROM_FILE), 'utf8'));
    discovery = {
      adapter: 'file',
      url: resolve(FROM_FILE),
      instanceSummaries: raw.instanceSummaries || [],
      candidates: raw.candidates || [],
    };
  } else {
    try {
      discovery = await probeMausBot(MAUSBOT_URL);
    } catch (err) {
      console.error(`[info] MausBot local API unavailable (${err.message})`);
      if (OPENAI_URL) {
        discovery = await probeOpenAICompat(OPENAI_URL);
      }
    }
  }

  const benchDir = detectLocalBenchDir();
  const localBench = loadLocalBenchEvidence(benchDir);

  const output = {
    schemaVersion: '0.1.0',
    probedAt,
    adapter: discovery.adapter,
    endpoint: discovery.url,
    instanceSummaries: discovery.instanceSummaries,
    candidateCount: discovery.candidates.length,
    candidates: discovery.candidates,
    localBenchDir: localBench.dir,
    localBenchBySlug: localBench.bySlug,
  };

  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, JSON.stringify(output, null, 2));

  console.log(
    JSON.stringify(
      {
        probedAt,
        outPath: OUT_PATH,
        adapter: output.adapter,
        instances: output.instanceSummaries,
        candidateCount: output.candidateCount,
        localBenchModels: Object.keys(output.localBenchBySlug).length,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error('[error] probe-local failed:', err);
  process.exit(1);
});
