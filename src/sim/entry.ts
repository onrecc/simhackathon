// Entry points for Sim Function blocks. Bundled by scripts/build-sim.ts into sim/bomtools.js (one IIFE,
// no imports) and pasted into each block with a one-line call at the end. See docs/SIM_WIRING.md.
//
//   Prepare  (Function)  -> BOMTOOLS.prepare(...)    lookup + score + normalize + candidates for each red line
//   Loop over <prepare.result.redLines>:
//     Pick Part (Agent, Claude, structured output)   chooses a candidate or NONE
//     Recheck  (Function) -> BOMTOOLS.recheck(...)   fresh DigiKey lookup + re-score of the pick
//   Finalize (Function)  -> BOMTOOLS.finalize(...)   fixed BOM CSV + report + summary
import { lookupBom, parseBom, type BomLineLookup } from "../bom.ts";
import { configure, normMpn, setCache, type CacheEntry, type DigiKeyConfig } from "../digikey.ts";
import { sha1Hex } from "../sha1.ts";
import { afterOf, asExact, brief, prepareCandidates, problems, recheckPick } from "../fix-core.ts";
import { scoreBom, scoreLine, type CompanyRule, type Level, type ScoredLine, type ScoreSummary } from "../score.ts";
import { fixedBomCsv, type FixReport, type LineFix } from "../fix-report.ts";

/** Sim inlines block outputs as values; accept raw values, JSON strings, and {result: ...} wrappers. */
function unwrap<T>(v: unknown): T {
  let x: any = v;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      return x as T;
    }
  }
  if (x && typeof x === "object" && !Array.isArray(x) && "result" in x && Object.keys(x).length <= 3) x = x.result;
  return x as T;
}

/** company_rules rows from a Sim Table (`{id, data: {...}}`) or plain rule objects. */
function toRules(rows: unknown): CompanyRule[] {
  const list = unwrap<any[]>(rows);
  if (!Array.isArray(list)) return [];
  return list
    .map((r) => (r && typeof r === "object" && "data" in r ? r.data : r))
    .filter((r) => r && r.field && r.op)
    .map((r) => ({
      ...r,
      value: typeof r.value === "string" && /^[\[{]/.test(r.value.trim()) ? JSON.parse(r.value) : r.value,
      active: r.active === undefined ? true : r.active === true || r.active === "true",
    }));
}

// ---------- persistent DigiKey cache (Sim table digikey_cache, read/written per key over Sim's API) ----------
// Columns: key (sha1 hex of the cache key string, unique), path, status, data (json), at (ms).
// The key matches src/cache-node.ts file names, so the table can be seeded from a local .cache/digikey.
// Any cache error counts as a miss: the cache must never fail a run.

const SIM_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // a hackathon day; stock/price drift within it is fine

export interface SimCacheConfig {
  apiKey?: string; // {{SIM_CACHE_KEY}}: a Sim workspace API key; empty = in-memory only
  workspaceId: string;
  tableId: string;
  baseUrl?: string;
}

const stats = { hits: 0, misses: 0, writes: 0, errors: 0 };

function setup(digikey: DigiKeyConfig, sc?: SimCacheConfig): typeof stats {
  configure({ ...digikey, noCache: false, cacheTtlMs: SIM_CACHE_TTL_MS });
  Object.assign(stats, { hits: 0, misses: 0, writes: 0, errors: 0 });
  const mem = new Map<string, CacheEntry>();
  const key = typeof sc?.apiKey === "string" ? sc.apiKey.trim() : "";
  const usable = Boolean(sc && key && sc.workspaceId && sc.tableId && !key.startsWith("{{"));
  const base = `${sc?.baseUrl ?? "https://www.sim.ai"}/api/v2/tables/${sc?.tableId}`;
  const call = async (path: string, body: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "X-API-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ workspaceId: sc!.workspaceId, ...(body as object) }),
    });
    if (!res.ok) throw new Error(`Sim tables ${res.status}`);
    return res.json();
  };
  setCache({
    async get(k) {
      if (mem.has(k)) return mem.get(k);
      if (!usable) return undefined;
      try {
        const r: any = await call("/query", { predicate: { field: "key", op: "eq", value: sha1Hex(k) }, limit: 1 });
        // Sim answers {data: [row...], nextCursor}; each row's cells are under .data.
        const rows = Array.isArray(r?.data) ? r.data : (r?.data?.rows ?? r?.rows ?? []);
        const d = rows[0]?.data;
        if (!d) return void stats.misses++;
        const e: CacheEntry = { at: Number(d.at) || 0, status: Number(d.status) || 200, data: unwrap(d.data) };
        mem.set(k, e);
        stats.hits++;
        return e;
      } catch {
        stats.errors++;
        return undefined;
      }
    },
    async set(k, v) {
      mem.set(k, v);
      if (!usable) return;
      try {
        await call("/rows/upsert", { data: { key: sha1Hex(k), path: k.split(" ")[2] ?? "", status: v.status, data: v.data, at: v.at }, conflictTarget: "key" });
        stats.writes++;
      } catch {
        stats.errors++;
      }
    },
  });
  return stats;
}

/** For other Sim bundles (e.g. sim/hw-pipeline-v2/build-src/fixentry.ts): call instead of configure() to use digikey_cache. */
export const DIGIKEY_CACHE_TABLE = { workspaceId: "7b81b770-63cb-4230-81c5-0382ae73c9c1", tableId: "tbl_325050b709e04dfc828112ae093c84df" };
export function configureWithSimCache(digikey: DigiKeyConfig, apiKey?: string): typeof stats {
  return setup(digikey, { apiKey, ...DIGIKEY_CACHE_TABLE });
}

const cacheLog = (s: typeof stats) =>
  `digikey_cache: ${s.hits} hits, ${s.writes} new rows (DigiKey API calls), ${s.misses} misses, ${s.errors} errors`;

export interface PrepareInput {
  bomCsv: string;
  buildQty: number | string;
  rules?: unknown;
  simCache?: SimCacheConfig;
  digikey: DigiKeyConfig;
}

export interface RedLineItem {
  index: number;
  line: number;
  designators: string[];
  requiredQty: number;
  failing: string[];
  lookup: BomLineLookup;
  candidateMpns: string[];
  prompt: string; // ready-to-send user message for the Pick Part agent
}

export interface Prepared {
  buildQty: number;
  rules: CompanyRule[];
  lookups: BomLineLookup[];
  scored: ScoredLine[];
  summary: ScoreSummary;
  fixes: LineFix[]; // non-red lines already settled (normalized / unchanged / skipped)
  redLines: RedLineItem[];
  log: string[];
  cacheStats: typeof stats;
}

function pickPrompt(l: BomLineLookup, failing: string[], candidates: ReturnType<typeof brief>[], rules: CompanyRule[]): string {
  const original = l.lookup.part ? brief(l.lookup.part) : { bomDescription: l.description, footprint: l.footprint };
  return [
    `BOM line ${l.line} (${l.designators.join(", ") || "no designators"}), required quantity ${l.requiredQty}.`,
    `Original part: ${JSON.stringify(original)}`,
    `Why it fails review: ${failing.join(" | ")}`,
    rules.length ? `Company rules (hard constraints): ${rules.filter((r) => r.active !== false).map((r) => `${r.field} ${r.op} ${JSON.stringify(r.value)} (${r.reason})`).join("; ")}` : "",
    candidates.length
      ? `Candidates (already filtered to the same package and to no red review signal):\n${JSON.stringify(candidates, null, 1)}`
      : "Candidates: none passed the filters.",
    `Pick the safest drop-in replacement: same function, same footprint/pinout, electrical ratings equal or better (voltage, current, tolerance, temperature range, dielectric), active lifecycle, enough stock. Prefer the same manufacturer family when equally good, then lower price. If none is safe, answer NONE.`,
    `Answer with JSON only: {"choice_mpn": "<exact MPN from the list or NONE>", "reason": "<1-2 sentences>", "fit_risks": ["..."]}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function prepare(input: PrepareInput): Promise<Prepared> {
  const cache = setup(input.digikey, input.simCache);
  const buildQty = Number(input.buildQty) || 1;
  const rules = toRules(input.rules);
  const log: string[] = [`rules loaded: ${rules.length}`];
  const lookups = await lookupBom(parseBom(unwrap<string>(input.bomCsv)), buildQty);
  const { lines: scored, summary } = scoreBom(lookups, rules);
  log.push(`scored ${lookups.length} lines: red ${summary.red}, yellow ${summary.yellow}, green ${summary.green}`);

  const fixes: LineFix[] = [];
  const redLines: RedLineItem[] = [];
  for (let i = 0; i < lookups.length; i++) {
    const l = lookups[i];
    const s = scored[i];
    const before = { mpn: l.mpn, manufacturer: l.manufacturer, overall: s.overall, problems: problems(s.signals) };
    const base = { line: l.line, designators: l.designators, requiredQty: l.requiredQty, before, attempts: [] };
    const p = l.lookup.part;
    if (s.overall === "skipped") fixes.push({ ...base, status: "skipped" });
    else if (s.overall !== "red") {
      if (p && (p.mpn !== l.mpn || p.manufacturer !== l.manufacturer))
        fixes.push({ ...base, status: "normalized", after: afterOf(p, scoreLine(asExact(l, p), rules).overall) });
      else fixes.push({ ...base, status: "unchanged" });
    } else {
      const { scored: cands, pkg, pool } = await prepareCandidates(l, rules, 1, new Set([normMpn(l.mpn || "")]));
      log.push(`line ${l.line}: red (${before.problems.join("; ")}); ${pool} candidates, ${cands.length} pass filters (package ${pkg ?? "?"})`);
      redLines.push({
        index: i,
        line: l.line,
        designators: l.designators,
        requiredQty: l.requiredQty,
        failing: before.problems,
        lookup: l,
        candidateMpns: cands.map((x) => x.c.mpn),
        prompt: pickPrompt(l, before.problems, cands.map((x) => brief(x.c)), rules),
      });
    }
  }
  log.push(`prepare ${cacheLog(cache)}`);
  return { buildQty, rules, lookups, scored, summary, fixes, redLines, log, cacheStats: { ...cache } };
}

export interface RecheckInput {
  item: unknown; // <loop.currentItem>
  pick: unknown; // the Pick Part agent output
  rules?: unknown;
  simCache?: SimCacheConfig;
  digikey: DigiKeyConfig;
}

/** Parse the agent's answer whatever shape Sim hands it over in. */
function parsePick(pick: unknown): { choice_mpn: string; reason: string; fit_risks: string[] } {
  let p: any = unwrap(pick);
  if (p && typeof p === "object" && typeof p.content === "string") p = p.content;
  if (typeof p === "string") {
    const m = p.match(/\{[\s\S]*\}/);
    try {
      p = m ? JSON.parse(m[0]) : { choice_mpn: "NONE", reason: p };
    } catch {
      p = { choice_mpn: "NONE", reason: `unparseable agent answer: ${p.slice(0, 200)}` };
    }
  }
  return { choice_mpn: String(p?.choice_mpn ?? "NONE"), reason: String(p?.reason ?? ""), fit_risks: Array.isArray(p?.fit_risks) ? p.fit_risks : [] };
}

export async function recheck(input: RecheckInput): Promise<LineFix & { kind: "recheck"; index: number; cache?: typeof stats }> {
  const cache = setup(input.digikey, input.simCache);
  const item = unwrap<RedLineItem>(input.item);
  const rules = toRules(input.rules);
  const l = item.lookup;
  const pick = parsePick(input.pick);
  const before = { mpn: l.mpn, manufacturer: l.manufacturer, overall: "red" as Level, problems: item.failing };
  const attempt = {
    attempt: 1,
    candidatesConsidered: item.candidateMpns.length,
    candidatesAfterFilter: item.candidateMpns.length,
    picker: "claude" as const,
    chosen: undefined as string | undefined,
    reason: pick.reason,
    fitRisks: pick.fit_risks,
    recheck: undefined as { overall: Level | "skipped"; failing: string[] } | undefined,
  };
  const base = { kind: "recheck" as const, index: item.index, line: item.line, designators: item.designators, requiredQty: item.requiredQty, before, attempts: [attempt] };
  if (pick.choice_mpn === "NONE") return { ...base, status: "needs_review" };
  const done = <T extends object>(r: T) => ({ ...r, cache: { ...cache } });
  if (!item.candidateMpns.some((m) => normMpn(m) === normMpn(pick.choice_mpn))) {
    attempt.reason += ` (rejected: ${pick.choice_mpn} is not in the candidate list)`;
    return { ...base, status: "needs_review" };
  }
  attempt.chosen = pick.choice_mpn;
  const re = await recheckPick(l, pick.choice_mpn, rules);
  attempt.recheck = { overall: re.overall, failing: re.failing };
  if (re.pass && re.part) return done({ ...base, status: "fixed" as const, after: afterOf(re.part, re.overall) });
  return done({ ...base, status: "needs_review" as const });
}

export interface FinalizeInput {
  prepared: unknown; // <prepare.result>
  results: unknown; // <eachredline.results> (any nesting)
}

export function finalize(input: FinalizeInput) {
  const prepared = unwrap<Prepared>(input.prepared);
  // Collect recheck outputs wherever the loop put them.
  const found: (LineFix & { index: number })[] = [];
  const walk = (x: any) => {
    x = unwrap(x);
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") {
      if (x.kind === "recheck" && typeof x.index === "number") found.push(x);
      else Object.values(x).forEach(walk);
    }
  };
  walk(input.results);
  const recheckCache: (typeof stats)[] = found.map((f: any) => f.cache).filter(Boolean);
  const total = { ...stats, hits: 0, misses: 0, writes: 0, errors: 0 };
  for (const c of [prepared.cacheStats, ...recheckCache].filter(Boolean)) for (const k of Object.keys(total) as (keyof typeof stats)[]) total[k] += c[k] ?? 0;
  const byIndex = new Map(found.map(({ cache: _c, kind: _k, ...f }: any) => [f.index, f as LineFix & { index: number }]));

  const lines: LineFix[] = [];
  let settled = 0;
  for (let i = 0; i < prepared.lookups.length; i++) {
    const red = prepared.redLines.find((r) => r.index === i);
    if (red) {
      const f = byIndex.get(i);
      lines.push(
        f ?? {
          line: red.line,
          designators: red.designators,
          requiredQty: red.requiredQty,
          before: { mpn: red.lookup.mpn, manufacturer: red.lookup.manufacturer, overall: "red", problems: red.failing },
          attempts: [],
          status: "needs_review",
        },
      );
    } else lines.push(prepared.fixes[settled++]);
  }
  const summary: Record<string, number> & FixReport["summary"] = { fixed: 0, normalized: 0, unchanged: 0, needs_review: 0, skipped: 0, redBefore: 0, redAfter: 0, digikeyApiCalls: total.writes, cacheHits: total.hits, cacheErrors: total.errors };
  for (const f of lines) {
    summary[f.status]++;
    if (f.before.overall === "red") summary.redBefore++;
    if ((f.after?.overall ?? f.before.overall) === "red") summary.redAfter++;
  }
  // Cost at the build quantity (DigiKey price break for each line's required qty), before and after the fixes.
  const cost = { buildQty: prepared.buildQty, costBefore: prepared.summary.totalCost, buildCost: 0, costPerBoard: 0, unpricedLines: 0, costDelta: 0 };
  lines.forEach((f, i) => {
    if (f.status === "skipped") return;
    const unit = f.after?.unitPrice ?? (f.after ? undefined : prepared.scored[i]?.unitPrice);
    if (unit === undefined) cost.unpricedLines++;
    else cost.buildCost += unit * f.requiredQty;
  });
  cost.buildCost = Math.round(cost.buildCost * 100) / 100;
  cost.costPerBoard = prepared.buildQty ? Math.round((cost.buildCost / prepared.buildQty) * 100) / 100 : 0;
  cost.costDelta = Math.round((cost.buildCost - cost.costBefore) * 100) / 100;
  Object.assign(summary, cost);
  const report: FixReport = { buildQty: prepared.buildQty, rules: prepared.rules, claudeUsed: true, summary, lines };
  const needsReview = lines.filter((l) => l.status === "needs_review").map((l) => ({ line: l.line, mpn: l.before.mpn, problems: l.before.problems, why: l.attempts.map((a) => a.reason) }));
  return {
    status: summary.redAfter === 0 ? "signed_off" : "needs_review",
    summary,
    fixedCsv: fixedBomCsv(prepared.lookups, report),
    needsReview,
    changes: lines
      .filter((l) => l.status === "fixed" || l.status === "normalized")
      .map((l) => ({ line: l.line, from: l.before.mpn, to: l.after?.mpn, manufacturer: l.after?.manufacturer, status: l.status, reason: l.attempts.at(-1)?.reason ?? "" })),
    report,
    log: [...prepared.log, ...recheckCache.map((c) => `recheck ${cacheLog(c)}`), `total ${cacheLog(total)}`],
  };
}
