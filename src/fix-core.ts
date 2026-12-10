// Runtime-neutral parts of the fix-and-recheck loop (no SDK, no Node imports), shared by
// the CLI loop (src/fix.ts, Claude via the Anthropic SDK) and the Sim blocks (src/sim/entry.ts, Claude via an Agent block).
import type { BomLine, BomLineLookup } from "./bom.ts";
import { lookupMpn, normMpn, search, substitutes, type PartRecord } from "./digikey.ts";
import { scoreLine, type CompanyRule, type Level, type Signal } from "./score.ts";

export const problems = (signals: Signal[]) => signals.filter((s) => s.level !== "green").map((s) => `${s.signal}: ${s.reason}`);

export const asExact = (l: BomLineLookup, part: PartRecord): BomLineLookup => ({
  ...l,
  mpn: part.mpn,
  manufacturer: part.manufacturer,
  lookup: { query: part.mpn, match: "exact", part, candidates: [] },
  issues: [],
});

/** Package token the replacement must share, e.g. "0603" or "28-SSOP". */
export function packageOf(l: BomLine, p?: PartRecord): string | undefined {
  const pkg = p?.parameters["Package / Case"];
  if (pkg && pkg !== "-") return pkg.split(",")[0].split("(")[0].trim();
  const size = `${l.footprint} ${l.description}`.match(/\b(0201|0402|0603|0805|1206|1210|2010|2512)\b/);
  return size?.[1];
}

export function samePackage(c: PartRecord, pkg: string | undefined): boolean {
  if (!pkg) return true;
  const cp = `${c.parameters["Package / Case"] ?? ""} ${c.parameters["Supplier Device Package"] ?? ""}`;
  return cp.toLowerCase().includes(pkg.toLowerCase());
}

/** Keyword query for alternates: DigiKey's own description is the best query; fall back to the BOM text. */
function queries(l: BomLine, p: PartRecord | undefined, attempt: number): string[] {
  const base = p?.description || [l.description, packageOf(l)].filter(Boolean).join(" ");
  if (attempt === 1) return [base];
  // Broaden: drop the last qualifiers (tolerance, wattage, ...) a step at a time.
  const words = base.split(/\s+/);
  return [words.slice(0, Math.max(3, words.length - attempt)).join(" ")];
}

async function gatherCandidates(l: BomLineLookup, attempt: number): Promise<PartRecord[]> {
  const p = l.lookup.part;
  const pool: PartRecord[] = [...l.lookup.candidates];
  if (attempt === 1 && p) {
    for (const s of (await substitutes(p.mpn).catch(() => [])).slice(0, 4)) {
      const r = await lookupMpn(s.mpn, l.requiredQty);
      if (r.part) pool.push(r.part);
    }
  }
  for (const q of queries(l, p, attempt)) pool.push(...(await search(q, 15, l.requiredQty).catch(() => [])));
  const seen = new Set<string>();
  return pool.filter((c) => c.mpn && !seen.has(normMpn(c.mpn)) && (seen.add(normMpn(c.mpn)), true));
}

const RANK: Record<string, number> = { green: 0, yellow: 1, red: 2, skipped: 3 };

/** Candidates for one red line: same package, not red under scoring + rules, best first (max 8). */
export async function prepareCandidates(l: BomLineLookup, rules: CompanyRule[], attempt: number, rejected: Set<string>) {
  const pool = await gatherCandidates(l, attempt);
  const pkg = packageOf(l, l.lookup.part);
  const scored = pool
    .filter((c) => !rejected.has(normMpn(c.mpn)) && samePackage(c, pkg))
    .map((c) => ({ c, overall: scoreLine(asExact(l, c), rules).overall }))
    .filter((x) => x.overall !== "red")
    .sort((a, b) => RANK[a.overall] - RANK[b.overall] || b.c.stock - a.c.stock || (a.c.unitPrice ?? 1e9) - (b.c.unitPrice ?? 1e9))
    .slice(0, 8);
  return { pool: pool.length, pkg, scored };
}

/** Compact view of a part for Claude's prompt. */
export function brief(c: PartRecord) {
  const keep = Object.entries(c.parameters)
    .filter(([k, v]) => v && v !== "-" && !/^(Base Product Number|Mfr|Series|Package|Product Status)$/.test(k))
    .slice(0, 14);
  return {
    mpn: c.mpn,
    manufacturer: c.manufacturer,
    description: c.description,
    lifecycle: c.lifecycle,
    stock: c.stock,
    unitPrice: c.unitPrice,
    leadWeeks: c.leadWeeks,
    parameters: Object.fromEntries(keep),
  };
}

export const afterOf = (part: PartRecord, overall: Level | "skipped") => ({
  mpn: part.mpn,
  manufacturer: part.manufacturer,
  digikeyPn: part.digikeyPn,
  overall,
  stock: part.stock,
  unitPrice: part.unitPrice,
  productUrl: part.productUrl,
});

/** Re-check a chosen replacement: fresh lookup by MPN, then score it as a real BOM line. */
export async function recheckPick(l: BomLineLookup, mpn: string, rules: CompanyRule[], fallback?: PartRecord) {
  const fresh = await lookupMpn(mpn, l.requiredQty);
  const part = fresh.part ?? fallback;
  if (!part) return { pass: false, overall: "red" as const, failing: [`${mpn} not found on re-check`] };
  const re = scoreLine(asExact(l, part), rules);
  return { pass: re.overall !== "red", overall: re.overall, failing: problems(re.signals), part };
}
