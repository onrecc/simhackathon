// Electrical fix loop for the HW Design Pipeline: turns red electrical findings into a patched design and
// re-runs the checks in src/electrical.ts. Pure: no I/O (DigiKey lookups happen in the Sim entry).
//
// Two kinds of fix, both re-checked by the same plain-code checks:
//   code   deterministic, from the findings themselves
//            supply_range + "fits rail X"        -> move the part to rail X
//            supply_range + "no rail fits"       -> add a standard-voltage rail inside the part's range, move it there
//            rail with no passing regulator      -> every catalog/DigiKey regulator that passes checkRegulator, best first
//            battery_life                        -> lowest-quiescent passing regulator on every rail (once)
//   claude a structured patch from the Revise Agent for what code can't decide (part swaps, cap upsizing, ...)
//            {rail_regulators, part_swaps, rail_moves, add_rails, reason}
// A patch is kept only if the re-check has fewer problems than before (never makes the design worse).
import { LOADS, REGULATORS, checkRegulator, normInputs, normRails, regFacts, runChecks, type CompanyRule, type DistributorPart, type Pick, type RailSpec, type Requirements } from "./electrical.ts";

export interface Patch {
  rail_regulators?: Record<string, string[]> | { rail: string; candidates: string[] }[];
  part_swaps?: { refdes: string; mpn: string; manufacturer?: string; reason?: string }[];
  rail_moves?: { refdes: string; rail: string; reason?: string }[];
  add_rails?: { name: string; v: number; from?: string; max_ma?: number; reason?: string }[];
  reason?: string;
}

export interface FixAction {
  by: "code" | "claude";
  kind: "rail_move" | "add_rail" | "regulator" | "part_swap";
  target: string;
  change: string;
  why: string;
  accepted?: boolean;
}

export interface Design {
  req: Requirements; // rails/inputs materialized (req.rails, req.inputs always set)
  picks: Pick[];
  candidates: Record<string, string[]>;
  keep: Record<string, string>;
}

export type CheckResult = ReturnType<typeof runChecks>;

export interface FixContext {
  rules: CompanyRule[];
  distributor: Record<string, DistributorPart | undefined>;
  maxTries?: number;
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const r2 = (x: number) => Math.round(x * 100) / 100;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x ?? null));
const STD_V = [3.3, 1.8, 5, 2.5, 1.2, 3, 2.8, 12, 1.5, 1.0, 9, 15, 24];

/** Rail name in the house style: 3.3 -> 3V3, 5 -> 5V, 1.8 -> 1V8. */
export const railName = (v: number) => (Number.isInteger(v) ? `${v}V` : String(v).replace(".", "V"));

/** Start a fixable design from the pipeline's raw inputs (rails/inputs made explicit so rails can be added). */
export function toDesign(req: Requirements, picks: Pick[], candidates: Record<string, string[]>, keep: Record<string, string> = {}): Design {
  const inputs = normInputs(req);
  const rails = normRails(req, inputs);
  return { req: { ...clone(req), inputs: clone(inputs), rails: clone(rails) }, picks: clone(picks), candidates: clone(candidates), keep: { ...keep } };
}

export function check(d: Design, ctx: FixContext): CheckResult {
  return runChecks({ req: d.req, picks: d.picks, candidates: d.candidates, seed: "", maxTries: ctx.maxTries ?? 3, rules: ctx.rules, distributor: ctx.distributor, keep: d.keep });
}

/** Lower is better: red findings plus rails without a passing regulator (those also show up as findings). */
export function badness(r: CheckResult): number {
  return r.findings.filter((f) => f.level === "red").length + r.failed_rails.length;
}

const refdesOf = (part?: string) => (part ?? "").split(" ")[0];

/** Regulators (catalog + any DigiKey record we hold) that pass on this rail, best first. */
export function passingRegulators(rail: RailSpec, r: CheckResult, ctx: FixContext, preferLowIq: boolean): string[] {
  const srcNode = r.inputs.find((i: any) => i.name === rail.from) ?? r.rails.find((x: any) => x.name === rail.from);
  if (!srcNode) return [];
  const src = "v_min" in srcNode ? { name: srcNode.name, v_min: (srcNode as any).v_min, v_max: (srcNode as any).v_max } : { name: srcNode.name, v_min: (srcNode as any).v, v_max: (srcNode as any).v };
  const load = r.rails.find((x: any) => x.name === rail.name)?.peak_ma ?? rail.max_ma ?? 0;
  const mpns = [...Object.keys(REGULATORS), ...Object.values(ctx.distributor).filter(Boolean).map((d) => d!.mpn)];
  const seen = new Set<string>();
  const ok: { mpn: string; iq: number; margin: number }[] = [];
  for (const mpn of mpns) {
    if (seen.has(norm(mpn))) continue;
    seen.add(norm(mpn));
    const f = regFacts(mpn, ctx.distributor);
    if (!f) continue;
    if (checkRegulator(mpn, rail, src, load, ctx.rules, ctx.distributor).pass) ok.push({ mpn, iq: f.iq_ua ?? 1e6, margin: f.iout_ma - load });
  }
  // battery boards: lowest quiescent current first; otherwise smallest regulator that still has headroom
  ok.sort((a, b) => (preferLowIq ? a.iq - b.iq || a.margin - b.margin : a.margin - b.margin || a.iq - b.iq));
  return ok.map((x) => x.mpn);
}

/** Deterministic patch from the current findings. `done` remembers one-shot fixes across passes. */
export function autoPatch(d: Design, r: CheckResult, ctx: FixContext, done: Set<string>): { patch: Design; actions: FixAction[] } {
  const p = clone(d);
  const actions: FixAction[] = [];
  const rails = p.req.rails!;

  for (const f of r.findings) {
    if (f.rule !== "supply_range" || f.level !== "red") continue;
    const refdes = refdesOf(f.part);
    const pick = p.picks.find((x) => x.refdes === refdes);
    if (!pick) continue;
    const fit = f.expected.match(/fits rail ([^)]+)\)/);
    if (fit) {
      const to = fit[1].split("/")[0];
      actions.push({ by: "code", kind: "rail_move", target: f.part!, change: `${f.rail} -> ${to}`, why: `supply range ${f.expected.split(" covers")[0].replace("supply ", "")} doesn't cover ${f.actual}; rail ${to} is inside it` });
      pick.rail = to;
      continue;
    }
    // no rail fits: add the most common standard voltage inside the part's range
    const range = f.expected.match(/supply ([\d.?]+)-([\d.?]+) V/);
    const lo = range && range[1] !== "?" ? Number(range[1]) : -Infinity;
    const hi = range && range[2] !== "?" ? Number(range[2]) : Infinity;
    const v = STD_V.find((x) => lo <= x && x <= hi);
    if (v === undefined) continue;
    let rail = rails.find((x) => Math.abs(x.v - v) < 0.01);
    if (!rail) {
      rail = { name: railName(v), v, from: rails[0]?.from ?? normInputs(p.req).find((i) => !i.charge_only)?.name };
      rails.push(rail);
      actions.push({ by: "code", kind: "add_rail", target: rail.name, change: `new ${v} V rail from ${rail.from}`, why: `${f.part} needs ${lo}-${hi} V and no rail in the tree fits` });
    }
    actions.push({ by: "code", kind: "rail_move", target: f.part!, change: `${f.rail} -> ${rail.name}`, why: `supply ${lo}-${hi} V; ${f.actual} is outside it` });
    pick.rail = rail.name;
  }

  // Rails with no passing regulator (incl. rails just added): pick from everything we can check.
  const bat = /batt|li-?ion|lipo|cell|aa\b|coin|cr2032/i.test(`${p.req.power_source ?? ""} ${(p.req.inputs ?? []).map((i) => i.kind ?? "").join(" ")}`);
  const failed = new Set([...r.failed_rails, ...rails.filter((x) => !r.rails.some((y: any) => y.name === x.name)).map((x) => x.name)]);
  for (const name of failed) {
    const rail = rails.find((x) => x.name === name);
    if (!rail || done.has(`reg:${name}`)) continue;
    // A regulator the Parts Agent already picked as a part (e.g. a 5 V boost for an RS-232 rail the architecture
    // planned) is reused first, so the fix never adds a second regulator for the same rail.
    const src = r.inputs.find((i: any) => i.name === rail.from) ?? r.rails.find((x: any) => x.name === rail.from);
    const load = r.rails.find((x: any) => x.name === name)?.peak_ma ?? rail.max_ma ?? 0;
    const own = src ? p.picks.find((x) => x.role !== "regulator" && regFacts(x.mpn, ctx.distributor) && checkRegulator(x.mpn, rail, "v_min" in src ? src : { name: src.name, v_min: src.v, v_max: src.v }, load, ctx.rules, ctx.distributor).pass) : undefined;
    if (own) {
      done.add(`reg:${name}`);
      own.role = "regulator";
      own.rail = name;
      p.candidates[name] = [own.mpn, ...passingRegulators(rail, r, ctx, bat).filter((m) => norm(m) !== norm(own.mpn)).slice(0, 3)];
      delete p.keep[name];
      actions.push({ by: "code", kind: "regulator", target: name, change: `use ${own.refdes} ${own.mpn} (already in the BOM)`, why: `${own.refdes} ${own.mpn} is a regulator the Parts Agent picked and it passes on ${name} (${rail.v} V from ${rail.from}); no second regulator added` });
      continue;
    }
    const list = passingRegulators(rail, r, ctx, bat);
    if (!list.length) continue;
    done.add(`reg:${name}`);
    p.candidates[name] = list.slice(0, 4);
    delete p.keep[name];
    actions.push({ by: "code", kind: "regulator", target: name, change: `candidates ${list.slice(0, 4).join(", ")}`, why: `no proposed regulator passed on ${name} (${rail.v} V from ${rail.from}); these pass the same checks` });
  }

  // Battery life short: switch every rail to its lowest-Iq passing regulator (one shot).
  if (r.findings.some((f) => f.rule === "battery_life" && f.level === "red") && !done.has("battery_iq")) {
    done.add("battery_iq");
    for (const rail of rails) {
      const best = passingRegulators(rail, r, ctx, true)[0];
      const cur = r.rails.find((x: any) => x.name === rail.name)?.regulator;
      if (!best || best === cur) continue;
      p.candidates[rail.name] = [best, ...(p.candidates[rail.name] ?? []).filter((m) => m !== best)];
      delete p.keep[rail.name];
      actions.push({ by: "code", kind: "regulator", target: rail.name, change: `${cur ?? "none"} -> ${best}`, why: `battery life misses target; ${best} has the lowest quiescent current that passes on ${rail.name}` });
    }
  }
  return { patch: p, actions };
}

/** Normalize the Revise Agent's rail_regulators (map or [{rail, candidates}]). */
function railRegs(x: Patch["rail_regulators"]): Record<string, string[]> {
  if (!x) return {};
  if (Array.isArray(x)) return Object.fromEntries(x.filter((e) => e && e.rail).map((e) => [e.rail, e.candidates ?? []]));
  return x;
}

/** Apply a Claude patch. Swaps to parts we hold no facts for are refused (they'd hide a red as "unverified"). */
export function applyPatch(d: Design, patch: Patch, ctx: FixContext): { patch: Design; actions: FixAction[]; refused: string[] } {
  const p = clone(d);
  const actions: FixAction[] = [];
  const refused: string[] = [];
  const why = (s?: string) => s || patch.reason || "Revise Agent";
  for (const a of patch.add_rails ?? []) {
    const v = Number(a.v);
    if (!a.name || !Number.isFinite(v) || p.req.rails!.some((x) => x.name === a.name)) continue;
    p.req.rails!.push({ name: a.name, v, from: a.from || p.req.rails![0]?.from, ...(a.max_ma ? { max_ma: Number(a.max_ma) } : {}) });
    actions.push({ by: "claude", kind: "add_rail", target: a.name, change: `new ${v} V rail from ${a.from || p.req.rails![0]?.from}`, why: why(a.reason) });
  }
  const names = new Set([...p.req.rails!.map((x) => x.name), ...(p.req.inputs ?? []).map((x) => x.name)]);
  for (const m of patch.rail_moves ?? []) {
    const pick = p.picks.find((x) => x.refdes === m.refdes);
    if (!pick) { refused.push(`move ${m.refdes}: no such refdes`); continue; }
    if (!names.has(m.rail)) { refused.push(`move ${m.refdes}: rail ${m.rail} not in the power tree`); continue; }
    actions.push({ by: "claude", kind: "rail_move", target: `${pick.refdes} ${pick.mpn}`, change: `${pick.rail ?? "auto"} -> ${m.rail}`, why: why(m.reason) });
    pick.rail = m.rail;
  }
  for (const s of patch.part_swaps ?? []) {
    const pick = p.picks.find((x) => x.refdes === s.refdes);
    if (!pick || !s.mpn) { refused.push(`swap ${s.refdes}: no such refdes`); continue; }
    const known = Object.keys(LOADS).some((k) => norm(k) === norm(s.mpn)) || !!ctx.distributor[norm(s.mpn)];
    if (!known) { refused.push(`swap ${s.refdes} -> ${s.mpn}: no datasheet facts or DigiKey record, can't verify`); continue; }
    actions.push({ by: "claude", kind: "part_swap", target: s.refdes, change: `${pick.mpn} -> ${s.mpn}`, why: why(s.reason) });
    pick.mpn = s.mpn;
    if (s.manufacturer) pick.manufacturer = s.manufacturer;
  }
  for (const [rail, list] of Object.entries(railRegs(patch.rail_regulators))) {
    if (!names.has(rail) || !list?.length) continue;
    p.candidates[rail] = list;
    delete p.keep[rail];
    actions.push({ by: "claude", kind: "regulator", target: rail, change: `candidates ${list.join(", ")}`, why: why() });
  }
  return { patch: p, actions, refused };
}

export interface FixResult {
  design: Design;
  result: CheckResult;
  actions: FixAction[]; // accepted and rejected, in order
  history: string[]; // one line per step
  before: number;
  after: number;
}

/**
 * Deterministic passes until clean or no progress. Optionally starts with a Claude patch.
 * Every step is re-checked; a step that doesn't reduce badness is rolled back.
 */
export function fixLoop(d0: Design, r0: CheckResult, ctx: FixContext, claude?: Patch, maxPasses = 4): FixResult {
  let d = d0, r = r0;
  const before = badness(r0);
  const actions: FixAction[] = [];
  const history: string[] = [];
  const done = new Set<string>();
  const step = (label: string, next: Design, acts: FixAction[]) => {
    if (!acts.length) return false;
    const nr = check(next, ctx);
    const ok = badness(nr) < badness(r) || (badness(nr) === badness(r) && nr.failed_rails.length < r.failed_rails.length);
    for (const a of acts) actions.push({ ...a, accepted: ok });
    history.push(`${label}: ${acts.map((a) => `${a.kind} ${a.target} ${a.change}`).join("; ")} -> ${badness(r)} -> ${badness(nr)} problems ${ok ? "ACCEPTED" : "ROLLED BACK"}`);
    if (ok) (d = next), (r = nr);
    return ok;
  };
  if (claude) {
    const { patch, actions: acts, refused } = applyPatch(d, claude, ctx);
    if (refused.length) history.push(`claude patch refused: ${refused.join("; ")}`);
    step("claude patch", patch, acts);
  }
  for (let i = 0; i < maxPasses && badness(r) > 0; i++) {
    const { patch, actions: acts } = autoPatch(d, r, ctx, done);
    if (!acts.length) break;
    // One-step lookahead: a rail move can overload that rail's regulator; judge the move together with
    // the regulator re-pick it triggers instead of rolling the move back on its own.
    let next = patch, all = acts;
    const nr = check(patch, ctx);
    if (badness(nr) >= badness(r)) {
      const more = autoPatch(patch, nr, ctx, done);
      if (more.actions.length) (next = more.patch), (all = [...acts, ...more.actions]);
    }
    if (!step(`code pass ${i + 1}`, next, all)) break;
  }
  return { design: d, result: r, actions, history, before, after: badness(r) };
}

/** Text for the Revise Agent: what is still red and what was already tried. */
export function reviseBrief(f: FixResult): string {
  const red = f.result.findings.filter((x) => x.level === "red").map((x) => `- ${x.rule}${x.part ? ` ${x.part}` : ""}${x.rail ? ` [${x.rail}]` : ""}: need ${x.expected}, got ${x.actual} (${x.source})`);
  const tree = f.design.req.rails!.map((x) => `${x.name} ${x.v} V from ${x.from}`).join("; ");
  const inputs = (f.design.req.inputs ?? []).map((i) => `${i.name} ${i.v_min}-${i.v_max} V${i.kind ? ` ${i.kind}` : ""}`).join("; ");
  const picks = f.design.picks.map((p) => `${p.refdes} ${p.mpn}${p.rail ? ` @${p.rail}` : ` @${f.result.assignment[p.refdes] ?? "auto"}`}`).join("; ");
  return [
    `Still red after the code fixes (${f.after} problems):`,
    ...red,
    ...f.result.failed_rails.map((x) => `- rail ${x}: no regulator passed`),
    `Inputs: ${inputs}`,
    `Rails: ${tree}`,
    `Regulators: ${f.result.rails.map((x: any) => `${x.name}=${x.regulator ?? "NONE"}`).join(", ")}`,
    `Parts: ${picks}`,
    `Already tried: ${f.history.join(" | ") || "nothing"}`,
  ].join("\n");
}

/** BOM lines for Build BOM: patched picks + one regulator per rail. */
export function bomLines(d: Design, r: CheckResult) {
  // A pick with qty_per_board 0 means "already covered by another part" (e.g. log memory inside the BLE module):
  // not a BOM line. Missing qty means 1. The same refdes + MPN listed twice is one line.
  const seen = new Set<string>();
  const parts = d.picks
    .filter((p) => p.role !== "regulator")
    .filter((p) => { const q: unknown = p.qty_per_board; return !(q !== undefined && q !== null && q !== "" && Number(q) === 0); })
    .filter((p) => { const k = `${String(p.refdes ?? "").trim().toUpperCase()}|${String(p.mpn ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase()}`; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((p) => ({ refdes: p.refdes, block_id: p.block_id, mpn: p.mpn, manufacturer: p.manufacturer ?? "", qty_per_board: Number(p.qty_per_board) || 1, role: p.role, rail: p.rail ?? r.assignment[p.refdes] ?? "", reason: (p as any).reason ?? "" }));
  const regs = r.regulators.map((g: any) => ({ refdes: d.picks.find((p) => p.role === "regulator" && p.rail === g.rail && norm(p.mpn) === norm(g.mpn))?.refdes ?? g.refdes, block_id: "power", mpn: g.mpn, manufacturer: g.manufacturer ?? "", qty_per_board: 1, role: "regulator", rail: g.rail, reason: `${g.rail} ${g.v} V from ${g.from} (${g.topology}); passed electrical checks` }));
  return [...regs, ...parts];
}

export const _test = { r2 };
