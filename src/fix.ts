// Fix-and-recheck loop for the review stage.
// For every red BOM line: gather alternates (DigiKey substitutes + keyword search), drop anything in a different
// package or still scoring red (company_rules included), let Claude pick a form-fit-function replacement,
// then re-look it up and re-score it. Failures are fed back into the next attempt. Yellow data-quality lines
// (typo'd MPN, missing/variant manufacturer) are normalized to DigiKey's canonical record.
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { BomLine, BomLineLookup } from "./bom.ts";
import { lookupMpn, normMpn, search, substitutes, type PartRecord } from "./digikey.ts";
import { scoreLine, type CompanyRule, type Level, type Signal } from "./score.ts";

export interface FixAttempt {
  attempt: number;
  candidatesConsidered: number;
  candidatesAfterFilter: number;
  picker: "claude" | "auto";
  chosen?: string;
  reason: string;
  fitRisks?: string[];
  recheck?: { overall: Level | "skipped"; failing: string[] };
}

export interface LineFix {
  line: number;
  designators: string[];
  requiredQty: number;
  status: "fixed" | "normalized" | "unchanged" | "needs_review" | "skipped";
  before: { mpn: string; manufacturer: string; overall: Level | "skipped"; problems: string[] };
  after?: { mpn: string; manufacturer: string; digikeyPn?: string; overall: Level | "skipped"; stock: number; unitPrice?: number; productUrl?: string };
  attempts: FixAttempt[];
}

export interface FixReport {
  buildQty: number;
  rules: CompanyRule[];
  claudeUsed: boolean;
  summary: Record<LineFix["status"], number> & { redBefore: number; redAfter: number };
  lines: LineFix[];
}

const problems = (signals: Signal[]) => signals.filter((s) => s.level !== "green").map((s) => `${s.signal}: ${s.reason}`);
const asExact = (l: BomLineLookup, part: PartRecord): BomLineLookup => ({
  ...l,
  mpn: part.mpn,
  manufacturer: part.manufacturer,
  lookup: { query: part.mpn, match: "exact", part, candidates: [] },
  issues: [],
});

/** Package token the replacement must share, e.g. "0603" or "28-SSOP". */
function packageOf(l: BomLine, p?: PartRecord): string | undefined {
  const pkg = p?.parameters["Package / Case"];
  if (pkg && pkg !== "-") return pkg.split(",")[0].split("(")[0].trim();
  const size = `${l.footprint} ${l.description}`.match(/\b(0201|0402|0603|0805|1206|1210|2010|2512)\b/);
  return size?.[1];
}

function samePackage(c: PartRecord, pkg: string | undefined): boolean {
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

// ---------- picker ----------

const Pick = z.object({
  choice_mpn: z.string().describe('Exact MPN from the candidate list, or "NONE" if no candidate is a safe replacement'),
  reason: z.string().describe("One or two sentences: why this part is a form-fit-function replacement"),
  fit_risks: z.array(z.string()).describe("Anything the designer should double-check (e.g. slightly different ESR)"),
});

let client: Anthropic | undefined;
const claudeAvailable = () => Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) && process.env.FIX_NO_CLAUDE !== "true";

function brief(c: PartRecord) {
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

async function pickWithClaude(l: BomLineLookup, failing: string[], candidates: PartRecord[], rules: CompanyRule[], history: FixAttempt[]) {
  client ??= new Anthropic();
  const original = l.lookup.part ? brief(l.lookup.part) : { bomDescription: l.description, footprint: l.footprint };
  const prompt = [
    `BOM line ${l.line} (${l.designators.join(", ") || "no designators"}), required quantity ${l.requiredQty}.`,
    `Original part: ${JSON.stringify(original)}`,
    `Why it fails review: ${failing.join(" | ")}`,
    rules.length ? `Company rules (hard constraints): ${rules.filter((r) => r.active !== false).map((r) => `${r.field} ${r.op} ${JSON.stringify(r.value)} (${r.reason})`).join("; ")}` : "",
    history.length ? `Earlier attempts that failed re-check:\n${history.map((h) => `- ${h.chosen ?? "none"}: ${h.recheck?.failing.join("; ") ?? h.reason}`).join("\n")}` : "",
    `Candidates (already filtered to the same package and to no red review signal):\n${JSON.stringify(candidates.map(brief), null, 1)}`,
    `Pick the safest drop-in replacement: same function, same footprint/pinout, electrical ratings equal or better (voltage, current, tolerance, temperature range, dielectric), active lifecycle, enough stock. Prefer the same manufacturer family when equally good, then lower price. If none is safe, answer NONE.`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const response = await client.beta.messages.parse({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: "You are a senior hardware component engineer reviewing a production BOM. You only choose parts from the candidate list you are given.",
    messages: [{ role: "user", content: prompt }],
    output_config: { effort: "low", format: betaZodOutputFormat(Pick) },
  });
  if (response.stop_reason === "refusal" || !response.parsed_output) throw new Error(`Claude gave no pick (${response.stop_reason})`);
  return response.parsed_output;
}

const RANK: Record<string, number> = { green: 0, yellow: 1, red: 2, skipped: 3 };

function autoPick(scored: { c: PartRecord; overall: string }[]) {
  const best = scored[0];
  return { choice_mpn: best.c.mpn, reason: `best-scoring candidate (${best.overall}, stock ${best.c.stock}, $${best.c.unitPrice})`, fit_risks: ["auto-picked without Claude: verify parameters"] };
}

// ---------- main loop ----------

export async function fixLine(l: BomLineLookup, rules: CompanyRule[], maxAttempts = 3): Promise<LineFix> {
  const s = scoreLine(l, rules);
  const before = { mpn: l.mpn, manufacturer: l.manufacturer, overall: s.overall, problems: problems(s.signals) };
  const base = { line: l.line, designators: l.designators, requiredQty: l.requiredQty, before, attempts: [] as FixAttempt[] };
  const p = l.lookup.part;
  const afterOf = (part: PartRecord, overall: Level | "skipped") => ({
    mpn: part.mpn,
    manufacturer: part.manufacturer,
    digikeyPn: part.digikeyPn,
    overall,
    stock: part.stock,
    unitPrice: part.unitPrice,
    productUrl: part.productUrl,
  });

  if (s.overall === "skipped") return { ...base, status: "skipped" };
  if (s.overall !== "red") {
    // Normalize typo'd MPNs / manufacturer names to DigiKey's canonical record.
    if (p && (p.mpn !== l.mpn || p.manufacturer !== l.manufacturer)) {
      const re = scoreLine(asExact(l, p), rules);
      return { ...base, status: "normalized", after: afterOf(p, re.overall) };
    }
    return { ...base, status: "unchanged" };
  }

  const pkg = packageOf(l, p);
  const rejected = new Set<string>([normMpn(l.mpn || "")]);
  let failing = before.problems;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const pool = await gatherCandidates(l, attempt);
    const scored = pool
      .filter((c) => !rejected.has(normMpn(c.mpn)) && samePackage(c, pkg))
      .map((c) => ({ c, overall: scoreLine(asExact(l, c), rules).overall }))
      .filter((x) => x.overall !== "red")
      .sort((a, b) => RANK[a.overall] - RANK[b.overall] || b.c.stock - a.c.stock || (a.c.unitPrice ?? 1e9) - (b.c.unitPrice ?? 1e9))
      .slice(0, 8);
    const a: FixAttempt = { attempt, candidatesConsidered: pool.length, candidatesAfterFilter: scored.length, picker: "auto", reason: "" };
    base.attempts.push(a);
    if (!scored.length) {
      a.reason = `no candidate in package ${pkg ?? "?"} passes review`;
      continue;
    }

    let pick;
    try {
      pick = claudeAvailable() ? await pickWithClaude(l, failing, scored.map((x) => x.c), rules, base.attempts.slice(0, -1)) : autoPick(scored);
      a.picker = claudeAvailable() ? "claude" : "auto";
    } catch (e) {
      pick = autoPick(scored);
      a.reason = `Claude unavailable (${e instanceof Error ? e.message : e}); `;
    }
    a.reason += pick.reason;
    a.fitRisks = pick.fit_risks;
    if (pick.choice_mpn === "NONE") continue;
    const chosen = scored.find((x) => normMpn(x.c.mpn) === normMpn(pick.choice_mpn));
    if (!chosen) {
      a.reason += ` (rejected: ${pick.choice_mpn} is not in the candidate list)`;
      continue;
    }
    a.chosen = chosen.c.mpn;

    // Re-check: look the chosen part up again by MPN and score it as a real BOM line.
    const fresh = await lookupMpn(chosen.c.mpn, l.requiredQty);
    const recheckPart = fresh.part ?? chosen.c;
    const re = scoreLine(asExact(l, recheckPart), rules);
    a.recheck = { overall: re.overall, failing: problems(re.signals) };
    if (re.overall !== "red") return { ...base, status: "fixed", after: afterOf(recheckPart, re.overall) };
    rejected.add(normMpn(chosen.c.mpn));
    failing = a.recheck.failing;
  }
  return { ...base, status: "needs_review" };
}

export async function fixBom(lines: BomLineLookup[], buildQty: number, rules: CompanyRule[] = [], concurrency = 4): Promise<FixReport> {
  const out: LineFix[] = new Array(lines.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, lines.length) }, async () => {
      while (next < lines.length) {
        const i = next++;
        out[i] = await fixLine(lines[i], rules);
      }
    }),
  );
  const summary = { fixed: 0, normalized: 0, unchanged: 0, needs_review: 0, skipped: 0, redBefore: 0, redAfter: 0 };
  for (const f of out) {
    summary[f.status]++;
    if (f.before.overall === "red") summary.redBefore++;
    if ((f.after?.overall ?? f.before.overall) === "red") summary.redAfter++;
  }
  return { buildQty, rules, claudeUsed: claudeAvailable(), summary, lines: out };
}

/** Fixed BOM as CSV (same columns as the demo BOM + DigiKey PN, review status and note). */
export function fixedBomCsv(lines: BomLineLookup[], report: FixReport): string {
  const q = (v: unknown) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [["Designator", "Qty", "Manufacturer", "MPN", "Description", "Footprint", "DNP", "DigiKey PN", "Review", "Note"]];
  lines.forEach((l, i) => {
    const f = report.lines[i];
    const a = f.after;
    const note =
      f.status === "fixed"
        ? `replaced ${l.mpn || "(no MPN)"}: ${f.attempts.at(-1)?.reason ?? ""}`
        : f.status === "normalized"
          ? `normalized from ${l.mpn} / ${l.manufacturer || "(no manufacturer)"}`
          : f.status === "needs_review"
            ? `NEEDS REVIEW: ${f.before.problems.join("; ")}`
            : "";
    rows.push([
      l.designators.join(","),
      String(l.qtyPerBoard),
      a?.manufacturer ?? l.manufacturer,
      a?.mpn ?? l.mpn,
      l.description,
      l.footprint,
      l.dnp ? "DNP" : "",
      a?.digikeyPn ?? l.lookup.part?.digikeyPn ?? "",
      a?.overall ?? f.before.overall,
      note,
    ]);
  });
  return rows.map((r) => r.map(q).join(",")).join("\n") + "\n";
}
