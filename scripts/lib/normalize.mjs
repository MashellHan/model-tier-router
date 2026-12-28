/**
 * Shared normalization and parsing helpers for model-tier-router.
 */

export const EFFORT_LEVELS = ['minimal', 'none', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent'];

export function normSlug(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Strip provider/route prefixes and fast/priority suffixes from a local model id
 * so it matches canonical public benchmark slugs (dots normalized to dashes).
 * Examples:
 *   "raven::gpt-6.3-astra" -> "gpt-6-3-astra"
 *   "raven/gemini-4-neon"  -> "gemini-4-neon"
 *   "deepseek-official/deepseek-flash" -> "deepseek-v4-1-flash"
 *   "gpt-6.2-sol+priority" -> "gpt-6-2-sol"
 */
export function canonicalModelSlug(rawId, label = '') {
  let s = String(rawId || '').trim();
  if (s.includes('::')) s = s.split('::').slice(-1)[0];
  if (s.includes('/')) s = s.split('/').slice(-1)[0];
  s = s.replace(/\+priority$/i, '');
  const slug = normSlug(s);

  const labelSlug = normSlug(label);
  if (slug === 'deepseek-flash' && labelSlug.includes('4-1')) {
    return 'deepseek-v4-1-flash';
  }
  if (/^deepseek-v4-1-flash-\d{4}$/.test(slug)) {
    return 'deepseek-v4-1-flash';
  }
  if (/^deepseek-v4-pro-\d{4}$/.test(slug)) {
    return 'deepseek-v4-pro';
  }
  return slug;
}

export function normEffort(raw) {
  const s = String(raw || '')
    .toLowerCase()
    .replace(/,.*$/, '')
    .replace(/default fallback/g, '')
    .replace(/non-reasoning/g, 'none')
    .replace(/extra/g, 'xhigh')
    .replace(/[^a-z]+/g, '')
    .trim();
  if (!s) return 'default';
  if (s === 'extrahigh' || s === 'xhigh') return 'xhigh';
  if (EFFORT_LEVELS.includes(s)) return s;
  return 'default';
}

export function extractEffortFromName(name, suffix = '') {
  const fromSuffix = normEffort(suffix);
  if (fromSuffix !== 'default') return fromSuffix;
  const m = String(name || '').match(/\(([^)]+)\)\s*$/);
  if (m) return normEffort(m[1]);
  return 'default';
}

export function numOrNull(v, scale = 1, digits = 2) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Number((n * scale).toFixed(digits));
}

export function extractNextFlightText(html) {
  let full = '';
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,"((?:\\.|[^"\\])*)"\]\)/g)) {
    try {
      full += JSON.parse(`"${m[1]}"`);
    } catch {
      // Ignore malformed chunks
    }
  }
  return full;
}

export function extractBalanced(str, startIdx, openCh, closeCh, maxLen = str.length) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  const limit = Math.min(str.length, startIdx + maxLen);
  for (let i = startIdx; i < limit; i++) {
    const ch = str[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return str.slice(startIdx, i + 1);
    }
  }
  return null;
}

export function decodeAstro(val) {
  if (!Array.isArray(val) || val.length < 2) return val;
  const [tag, payload] = val;
  if (tag === 0) {
    if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
      const out = {};
      for (const [k, v] of Object.entries(payload)) out[k] = decodeAstro(v);
      return out;
    }
    return payload;
  }
  if (tag === 1 && Array.isArray(payload)) {
    return payload.map(decodeAstro);
  }
  return payload;
}

/**
 * Normalize an agent/harness name from AA Coding Agent Index into a coarse family
 * so local runtimes (codex, antigravity, githubCopilot, claude, deepseek) can match
 * their own harness scores first before falling back to best-harness scores.
 */
export function normHarnessFamily(agentNameOrInstanceId) {
  const s = String(agentNameOrInstanceId || '').toLowerCase();
  if (s.includes('codex') || s === 'chatgpt') return 'codex';
  if (s.includes('antigravity')) return 'antigravity';
  if (s.includes('copilot')) return 'copilot';
  if (s.includes('claude')) return 'claude-code';
  if (s.includes('deepseek')) return 'deepseek';
  if (s.includes('opencode')) return 'opencode';
  return 'generic';
}

/**
 * Parse a canonical model slug into { family, version: number[] } so older generations
 * within the same family can be pruned deterministically without hardcoding model names.
 *
 * Examples:
 *   "gpt-6-3-astra"      -> { family: "gpt-astra", version: [6, 3] }
 *   "gpt-6-2-astra"      -> { family: "gpt-astra", version: [6, 2] }
 *   "gpt-6-astra"        -> { family: "gpt-astra", version: [6, 0] }
 *   "gpt-6-1-sol"        -> { family: "gpt-sol", version: [6, 1] }
 *   "gpt-6-2-sol"        -> { family: "gpt-sol", version: [6, 2] }
 *   "mai-code-2-1"       -> { family: "mai-code", version: [2, 1] }
 *   "mai-code-2"         -> { family: "mai-code", version: [2, 0] }
 *   "claude-opus-5-6"    -> { family: "claude-opus", version: [5, 6] }
 *   "gemini-3-8-flash"   -> { family: "gemini-flash", version: [3, 8] }
 *   "gemini-4-neon"      -> { family: "gemini-neon", version: [4, 0] }
 *   "deepseek-v4-1-flash"-> { family: "deepseek-flash", version: [4, 1] }
 */
export function parseModelFamily(slug) {
  const s = String(slug || '').toLowerCase();
  const tokens = s.split('-').filter(Boolean);
  const familyTokens = [];
  const versionNums = [];
  let inVersion = false;
  let versionDone = false;

  for (const tok of tokens) {
    const numMatch = tok.match(/^v?(\d+)$/);
    if (numMatch && !versionDone) {
      versionNums.push(Number(numMatch[1]));
      inVersion = true;
      continue;
    }
    if (inVersion) versionDone = true;
    familyTokens.push(tok);
  }

  if (!versionNums.length || !familyTokens.length) {
    return { family: s, version: [0] };
  }
  return { family: familyTokens.join('-'), version: versionNums };
}

export function compareVersions(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

