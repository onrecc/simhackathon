// Review-stage scoring: red / yellow / green per BOM line, following the table in docs/IDEA.md,
// plus learned company_rules (docs/PLAN.md). Pure functions, no I/O, no imports at runtime,
// so the same logic can be pasted into a Sim Function block.
import type { BomLineLookup } from "./bom.ts";
import type { PartRecord } from "./digikey.ts";

export type Level = "red" | "yellow" | "green";

export interface Signal {
  signal: string; // lifecycle | stock | lead_time | orderable | stocking | data_quality | compliance | reach | export | handling | rule:<id>
  level: Level;
  reason: string;
}

/** A learned rule, same shape as a company_rules row in PLAN.md. */
export interface CompanyRule {
  rule_id: string;
  field: string; // a PartRecord field, e.g. "stock", "lifecycle", "unitPrice", "leadWeeks", "manufacturer"
  op: "gte" | "lte" | "eq" | "neq" | "in" | "not_in";
  value: unknown;
  reason: string;
  level?: Level; // default red
  active?: boolean; // default true
}

export interface ScoredLine {
  line: number;
  designators: string[];
  mpn: string;
  manufacturer: string;
  requiredQty: number;
  overall: Level | "skipped";
  signals: Signal[];
  unitPrice?: number;
  extendedCost?: number;
  digikeyPn?: string;
  productUrl?: string;
}

export interface ScoreSummary {
  red: number;
  yellow: number;
  green: number;
  skipped: number;
  totalCost: number; // sum of known extended costs
  unpricedLines: number;
}

// Thresholds from the IDEA.md table.
export const THRESHOLDS = {
  stockYellowMultiple: 3, // yellow when stock < 3x required
  leadRedWeeks: 16, // red when > 16 weeks (only when short on stock)
  leadYellowWeeks: 8, // yellow when 8-16 weeks
};

const RANK: Record<Level, number> = { green: 0, yellow: 1, red: 2 };
const worst = (levels: Level[]): Level => levels.reduce<Level>((a, b) => (RANK[b] > RANK[a] ? b : a), "green");

function lifecycleSignal(p: PartRecord): Signal {
  switch (p.lifecycle) {
    case "obsolete":
    case "last_time_buy":
    case "discontinued":
      return { signal: "lifecycle", level: "red", reason: `${p.lifecycleRaw ?? p.lifecycle}${p.lastBuyDate ? `, last buy ${p.lastBuyDate}` : ""}` };
    case "nrnd":
      return { signal: "lifecycle", level: "yellow", reason: "Not recommended for new designs" };
    case "active":
      return { signal: "lifecycle", level: "green", reason: "Active" };
    default:
      return { signal: "lifecycle", level: "yellow", reason: `lifecycle ${p.lifecycleRaw ?? "unknown"}` };
  }
}

function stockSignals(p: PartRecord, required: number): Signal[] {
  const out: Signal[] = [];
  if (p.stock < required) {
    out.push({ signal: "stock", level: "red", reason: `stock ${p.stock} < required ${required}` });
    // Lead time only matters when we are short.
    if (p.leadWeeks === undefined) out.push({ signal: "lead_time", level: "yellow", reason: "short on stock, lead time unknown" });
    else if (p.leadWeeks > THRESHOLDS.leadRedWeeks) out.push({ signal: "lead_time", level: "red", reason: `lead ${p.leadWeeks} w > ${THRESHOLDS.leadRedWeeks} w` });
    else if (p.leadWeeks >= THRESHOLDS.leadYellowWeeks) out.push({ signal: "lead_time", level: "yellow", reason: `lead ${p.leadWeeks} w` });
    else out.push({ signal: "lead_time", level: "green", reason: `lead ${p.leadWeeks} w` });
  } else if (p.stock < THRESHOLDS.stockYellowMultiple * required) {
    out.push({ signal: "stock", level: "yellow", reason: `stock ${p.stock} < ${THRESHOLDS.stockYellowMultiple}x required ${required}` });
  } else {
    out.push({ signal: "stock", level: "green", reason: `stock ${p.stock} >= ${THRESHOLDS.stockYellowMultiple}x required ${required}` });
  }
  if (p.unitPrice === undefined) out.push({ signal: "orderable", level: "red", reason: "no DigiKey price: not orderable now" });
  if (p.moq && p.moq > required) out.push({ signal: "orderable", level: "yellow", reason: `MOQ ${p.moq} > required ${required}${p.packaging ? ` (${p.packaging})` : ""}` });
  if (p.normallyStocking === false) out.push({ signal: "stocking", level: "yellow", reason: "DigiKey does not normally stock this part" });
  return out;
}

function complianceSignal(p: PartRecord): Signal {
  const r = (p.rohs ?? "").toLowerCase();
  if (!r) return { signal: "compliance", level: "yellow", reason: "RoHS status unknown" };
  if (r.includes("non") || r.includes("not compliant")) return { signal: "compliance", level: "red", reason: p.rohs! };
  if (r.includes("compliant") || r.includes("exempt")) return { signal: "compliance", level: "green", reason: p.rohs! };
  return { signal: "compliance", level: "yellow", reason: p.rohs! };
}

/** REACH: yellow when DigiKey says the part is REACH-affected (contains an SVHC to declare). Unknown = no signal. */
function reachSignal(p: PartRecord): Signal | undefined {
  const r = (p.reach ?? "").toLowerCase();
  if (!r) return undefined;
  if (r.includes("unaffected")) return { signal: "reach", level: "green", reason: p.reach! };
  if (r.includes("affected")) return { signal: "reach", level: "yellow", reason: `${p.reach}: contains a substance of very high concern; declare it to customers` };
  return undefined;
}

/** Export classification + tariff code: yellow for export-controlled ECCNs (anything but EAR99). */
function exportSignal(p: PartRecord): Signal | undefined {
  const e = (p.eccn ?? "").trim().toUpperCase();
  if (!e) return undefined;
  const hts = p.htsus ? `; HTSUS ${p.htsus} (tariff classification)` : "";
  if (e === "EAR99") return { signal: "export", level: "green", reason: `ECCN EAR99${hts}` };
  return { signal: "export", level: "yellow", reason: `export-controlled ECCN ${e}: check licensing before shipping outside the US${hts}` };
}

/** Handling: moisture sensitivity (MSL 3+ needs dry-pack/bake control) and AEC-Q qualification (reported). */
function handlingSignal(p: PartRecord): Signal | undefined {
  const m = (p.msl ?? "").match(/^\s*(\d)/);
  const q = [p.qualification, p.grade].filter(Boolean).join(", ");
  const qual = q ? `; ${q}` : "";
  if (!m) return q ? { signal: "handling", level: "green", reason: q } : undefined;
  const lvl = Number(m[1]);
  if (lvl >= 3) return { signal: "handling", level: "yellow", reason: `MSL ${p.msl!.replace(/\s+/g, " ").trim()}: moisture sensitive, needs dry-pack storage or bake before reflow${qual}` };
  return { signal: "handling", level: "green", reason: `MSL ${p.msl!.replace(/\s+/g, " ").trim()}${qual}` };
}

function dataQualitySignal(l: BomLineLookup): Signal {
  if (l.lookup.match === "exact") {
    const soft = l.issues.filter((i) => /formatting differs|manufacturer differs|missing manufacturer|duplicate|designators/.test(i));
    return soft.length
      ? { signal: "data_quality", level: "yellow", reason: soft.join("; ") }
      : { signal: "data_quality", level: "green", reason: "exact MPN match" };
  }
  if (!l.mpn) {
    const vague = l.issues.find((i) => i.startsWith("vague "));
    return { signal: "data_quality", level: "red", reason: `no MPN; ${l.lookup.candidates.length} candidates from description${vague ? `; ${vague}` : ""}` };
  }
  if (l.lookup.match === "fuzzy")
    return { signal: "data_quality", level: "yellow", reason: `ambiguous match; closest: ${l.lookup.candidates.slice(0, 3).map((c) => c.mpn).join(", ")}` };
  return { signal: "data_quality", level: "red", reason: l.lookup.error ? `lookup failed: ${l.lookup.error}` : "MPN not found on DigiKey" };
}

function ruleHolds(rule: CompanyRule, p: PartRecord): boolean {
  const actual = (p as unknown as Record<string, unknown>)[rule.field];
  const num = (x: unknown) => (typeof x === "number" ? x : Number(x));
  switch (rule.op) {
    case "gte":
      return actual !== undefined && num(actual) >= num(rule.value);
    case "lte":
      return actual !== undefined && num(actual) <= num(rule.value);
    case "eq":
      return String(actual).toLowerCase() === String(rule.value).toLowerCase();
    case "neq":
      return String(actual).toLowerCase() !== String(rule.value).toLowerCase();
    case "in":
      return Array.isArray(rule.value) && rule.value.map((v) => String(v).toLowerCase()).includes(String(actual).toLowerCase());
    case "not_in":
      return Array.isArray(rule.value) && !rule.value.map((v) => String(v).toLowerCase()).includes(String(actual).toLowerCase());
  }
}

/** Score one looked-up BOM line. `rules` = active company_rules rows. */
export function scoreLine(l: BomLineLookup, rules: CompanyRule[] = []): ScoredLine {
  const p = l.lookup.part;
  const base = {
    line: l.line,
    designators: l.designators,
    mpn: p?.mpn ?? l.mpn,
    manufacturer: p?.manufacturer ?? l.manufacturer,
    requiredQty: l.requiredQty,
    digikeyPn: p?.digikeyPn,
    productUrl: p?.productUrl,
  };
  if (l.dnp) return { ...base, overall: "skipped", signals: [{ signal: "dnp", level: "green", reason: "do not populate" }] };

  const signals: Signal[] = [dataQualitySignal(l)];
  if (p) {
    signals.push(lifecycleSignal(p), ...stockSignals(p, l.requiredQty), complianceSignal(p));
    for (const sig of [reachSignal(p), exportSignal(p), handlingSignal(p)]) if (sig) signals.push(sig);
    // waive_stock_for_mpn rules (e.g. Maya's on-shelf stock) lift stock rules for the listed MPNs; guidance rules are
    // advice for the agents, not part predicates. Neither is checked against the part itself.
    const nm = (x: unknown) => String(x ?? "").replace(/[^a-z0-9]/gi, "").toLowerCase();
    const waived = rules.some((r) => r.active !== false && r.field === "waive_stock_for_mpn" && Array.isArray(r.value) && r.value.map(nm).some((v) => v === nm(p.mpn) || v === nm(l.mpn)));
    for (const r of rules) {
      if (r.active === false) continue;
      if (r.field === "waive_stock_for_mpn" || r.field === "guidance") continue;
      if (waived && r.field === "stock") continue;
      if (!ruleHolds(r, p)) signals.push({ signal: `rule:${r.rule_id}`, level: r.level ?? "red", reason: `company rule: ${r.field} ${r.op} ${JSON.stringify(r.value)} (${r.reason})` });
    }
  }
  const unitPrice = p?.unitPrice;
  return {
    ...base,
    overall: worst(signals.map((s) => s.level)),
    signals,
    unitPrice,
    extendedCost: unitPrice !== undefined ? Math.round(unitPrice * l.requiredQty * 100) / 100 : undefined,
  };
}

export function scoreBom(lines: BomLineLookup[], rules: CompanyRule[] = []): { lines: ScoredLine[]; summary: ScoreSummary } {
  const scored = lines.map((l) => scoreLine(l, rules));
  const summary: ScoreSummary = { red: 0, yellow: 0, green: 0, skipped: 0, totalCost: 0, unpricedLines: 0 };
  for (const s of scored) {
    summary[s.overall]++;
    if (s.overall === "skipped") continue;
    if (s.extendedCost !== undefined) summary.totalCost += s.extendedCost;
    else summary.unpricedLines++;
  }
  summary.totalCost = Math.round(summary.totalCost * 100) / 100;
  return { lines: scored, summary };
}
