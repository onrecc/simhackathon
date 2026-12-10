// Sim Function block entry for the electrical fix loop (HW Design Pipeline v2). Bundled by
// scripts/build-electrical-fix.ts into sim/blocks/electrical-fix-*.js and sim/hw-pipeline-v2/functions/electrical-*.js.
//   EFIX.autofix(...)  after Code Checks: deterministic fixes (rail moves, new rails, regulator picks), re-checked
//   EFIX.apply(...)    after a Revise Agent: applies its patch (looked up on DigiKey first), then code passes again
//   EFIX.bom(...)      Build BOM replacement: BOM lines from the final patched design
import { configure, lookupMpn, setCache, type CacheEntry, type DigiKeyConfig } from "../digikey.ts";
import { LOADS, REGULATORS, candidateMap, catalogText, type CompanyRule, type DistributorPart, type Pick, type Requirements } from "../electrical.ts";
import { badness, bomLines, check, fixLoop, reviseBrief, toDesign, type Design, type FixResult, type Patch } from "../electrical-fix.ts";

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

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const known = (mpn: string) => [LOADS, REGULATORS].some((t) => Object.keys(t).some((k) => norm(k) === norm(mpn)));

let ready = false;
async function lookups(mpns: string[], digikey: DigiKeyConfig | undefined, have: Record<string, unknown> = {}, max = 16) {
  const out: Record<string, DistributorPart | undefined> = {};
  const errors: string[] = [];
  const todo = [...new Set(mpns.filter((m) => m && !known(m) && !have[norm(m)]))].slice(0, max);
  const id = typeof digikey?.clientId === "string" ? digikey.clientId.trim() : "";
  if (!id || id.startsWith("{{")) return { out, errors: todo.length ? ["no DigiKey credentials: lookups skipped"] : [] };
  if (!ready) {
    configure({ ...digikey!, noCache: false } as DigiKeyConfig);
    const mem = new Map<string, CacheEntry>();
    setCache({ async get(k) { return mem.get(k); }, async set(k, v) { mem.set(k, v); } });
    ready = true;
  }
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, todo.length) }, async () => {
      while (i < todo.length) {
        const mpn = todo[i++];
        const r = await lookupMpn(mpn, 1);
        if (r.part) out[norm(mpn)] = { mpn: r.part.mpn, manufacturer: r.part.manufacturer, category: (r.part as any).category, description: r.part.description, parameters: r.part.parameters ?? {} };
        else errors.push(`${mpn}: ${r.error ? "lookup error" : `no exact DigiKey match (${r.match})`}`);
      }
    }),
  );
  return { out, errors };
}

function toCandidates(v: unknown, req: Requirements): Record<string, string[]> {
  const x = unwrap<any>(v);
  if (Array.isArray(x) && x.length && typeof x[0] === "object" && x[0] && "rail" in x[0]) return Object.fromEntries(x.map((e: any) => [e.rail, e.candidates ?? e.mpns ?? []]));
  return candidateMap(Array.isArray(x) ? x : x && typeof x === "object" ? x : [], req);
}

function output(f: FixResult, distributor: Record<string, DistributorPart | undefined>, round: string, notes: string[] = []) {
  const r = f.result;
  const accepted = f.actions.filter((a) => a.accepted);
  const fixLines = accepted.map((a) => `FIX (${a.by}) ${a.kind} ${a.target}: ${a.change} - ${a.why}`);
  const status = r.electrical_pass ? (accepted.length ? "fixed" : "passed") : "failed";
  const summary = `${round}: ${f.before} -> ${f.after} problems; ${accepted.length} fix(es) applied${r.electrical_pass ? "; electrical checks pass" : "; still red"}`;
  return {
    ...r,
    log_status: status,
    pass: r.electrical_pass, // gate: true = nothing left to fix
    fixed: accepted.length > 0 && r.electrical_pass,
    before: f.before,
    after: f.after,
    actions: f.actions,
    history: f.history,
    design: f.design,
    picks: f.design.picks,
    requirements: f.design.req,
    distributor,
    revise_brief: r.electrical_pass ? "" : reviseBrief(f),
    failure_text: [summary, ...fixLines, ...notes, r.failure_text].join("\n"),
    detail: [summary, ...fixLines, ...f.history, ...notes].join(" | "),
  };
}

export interface AutofixArgs {
  prior: unknown; // <codechecks.result> (ELECTRICAL.check output)
  req: unknown; // <requirementsagent>
  picks: unknown; // <partsagent.picks>
  candidates: unknown; // <partsagent.rail_regulators> or <partsagent.regulator_candidates>
  rules?: unknown;
  maxTries?: unknown;
}

export async function autofix(a: AutofixArgs) {
  const prior = unwrap<any>(a.prior) || {};
  const req = unwrap<Requirements>(a.req);
  const distributor = { ...(prior.distributor ?? {}) };
  const ctx = { rules: unwrap<CompanyRule[]>(a.rules) || [], distributor, maxTries: Number(a.maxTries) || 3 };
  const d = toDesign(req, unwrap<Pick[]>(a.picks) || [], toCandidates(a.candidates, req), prior.keep ?? {});
  const f = fixLoop(d, check(d, ctx), ctx);
  return output(f, distributor, "electrical auto-fix");
}

export async function apply(a: { prior: unknown; patch: unknown; rules?: unknown; maxTries?: unknown; digikey?: DigiKeyConfig }) {
  const prior = unwrap<any>(a.prior) || {};
  const design = prior.design as Design;
  if (!design) throw new Error("apply: prior has no design (wire it to Electrical Auto Fix or the previous Apply)");
  // A prior that already passes is passed through untouched (the gate before this block normally prevents that).
  const patch = unwrap<Patch>(a.patch) || {};
  const regs = Array.isArray(patch.rail_regulators) ? patch.rail_regulators.flatMap((x) => x.candidates ?? []) : Object.values(patch.rail_regulators ?? {}).flat();
  const { out, errors } = await lookups([...(patch.part_swaps ?? []).map((s) => s.mpn), ...regs], a.digikey, prior.distributor ?? {});
  const distributor = { ...(prior.distributor ?? {}), ...out };
  const ctx = { rules: unwrap<CompanyRule[]>(a.rules) || [], distributor, maxTries: Number(a.maxTries) || 3 };
  const r0 = check(design, ctx);
  if (badness(r0) === 0) return output({ design, result: r0, actions: [], history: ["already passing"], before: 0, after: 0 }, distributor, "revise");
  const f = fixLoop(design, r0, ctx, patch);
  return output(f, distributor, "revise + re-check", [...(patch.reason ? [`Revise Agent: ${patch.reason}`] : []), ...errors.map((e) => `lookup: ${e}`)]);
}

/** Build BOM from the last electrical result that ran (apply2 > apply1 > autofix). */
export function bom(a: { results: unknown[]; buildQty?: unknown }) {
  const all = (a.results || []).map((x) => unwrap<any>(x)).filter((x) => x && typeof x === "object" && x.design);
  const last = all[all.length - 1];
  if (!last) throw new Error("bom: no electrical result with a design");
  const lines = bomLines(last.design, last);
  const q = (s: unknown) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const csv = ["refdes,qty_per_board,mpn,manufacturer,rail"].concat(lines.map((l) => [l.refdes, l.qty_per_board, q(l.mpn), q(l.manufacturer), l.rail].join(","))).join("\n");
  const attempts = all.flatMap((x) => x.attempts ?? []);
  const fixes = all.flatMap((x) => (x.actions ?? []).filter((y: any) => y.accepted));
  const regs = last.regulators ?? [];
  return {
    log_status: last.electrical_pass ? "passed" : "failed",
    attempt_count: attempts.length,
    timestamp: new Date().toISOString(),
    lines,
    csv,
    build_qty: Number(a.buildQty) || 10,
    regulator: regs[0]?.mpn ?? null,
    regulators: regs,
    regulator_attempts: attempts,
    regulator_ok: (last.failed_rails ?? []).length === 0,
    electrical_pass: !!last.electrical_pass,
    electrical_fixes: fixes,
    remaining_red: (last.findings ?? []).filter((f: any) => f.level === "red"),
    detail: `${lines.length} lines; regulators ${regs.map((g: any) => `${g.rail}=${g.mpn}`).join(", ") || "NONE PASSED"}; ${fixes.length} electrical fix(es) applied; ${last.electrical_pass ? "electrical checks pass" : `${(last.findings ?? []).filter((f: any) => f.level === "red").length} red left`}`,
  };
}

export function catalog() {
  return catalogText();
}
