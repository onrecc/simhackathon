// Entry points for Sim Function blocks. Bundled by scripts/build-sim.ts into sim/bomtools.js (one IIFE,
// no imports) and pasted into each block with a one-line call at the end. See docs/SIM_WIRING.md.
//
//   Prepare  (Function)  -> BOMTOOLS.prepare(...)    lookup + score + normalize + candidates for each red line
//   Loop over <prepare.result.redLines>:
//     Pick Part (Agent, Claude, structured output)   chooses a candidate or NONE
//     Recheck  (Function) -> BOMTOOLS.recheck(...)   fresh DigiKey lookup + re-score of the pick
//   Finalize (Function)  -> BOMTOOLS.finalize(...)   fixed BOM CSV + report + summary
import { lookupBom, parseBom, type BomLineLookup } from "../bom.ts";
import { configure, normMpn, type DigiKeyConfig } from "../digikey.ts";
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

export interface PrepareInput {
  bomCsv: string;
  buildQty: number | string;
  rules?: unknown;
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
  configure({ ...input.digikey, noCache: false });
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
  return { buildQty, rules, lookups, scored, summary, fixes, redLines, log };
}

export interface RecheckInput {
  item: unknown; // <loop.currentItem>
  pick: unknown; // the Pick Part agent output
  rules?: unknown;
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

export async function recheck(input: RecheckInput): Promise<LineFix & { kind: "recheck"; index: number }> {
  configure({ ...input.digikey, noCache: false });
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
  if (!item.candidateMpns.some((m) => normMpn(m) === normMpn(pick.choice_mpn))) {
    attempt.reason += ` (rejected: ${pick.choice_mpn} is not in the candidate list)`;
    return { ...base, status: "needs_review" };
  }
  attempt.chosen = pick.choice_mpn;
  const re = await recheckPick(l, pick.choice_mpn, rules);
  attempt.recheck = { overall: re.overall, failing: re.failing };
  if (re.pass && re.part) return { ...base, status: "fixed", after: afterOf(re.part, re.overall) };
  return { ...base, status: "needs_review" };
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
  const byIndex = new Map(found.map((f) => [f.index, f]));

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
  const summary = { fixed: 0, normalized: 0, unchanged: 0, needs_review: 0, skipped: 0, redBefore: 0, redAfter: 0 };
  for (const f of lines) {
    summary[f.status]++;
    if (f.before.overall === "red") summary.redBefore++;
    if ((f.after?.overall ?? f.before.overall) === "red") summary.redAfter++;
  }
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
    log: prepared.log,
  };
}
