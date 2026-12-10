// Fix-loop report types and the fixed-BOM CSV writer (runtime-neutral; used by the CLI and Sim).
import type { BomLineLookup } from "./bom.ts";
import type { CompanyRule, Level } from "./score.ts";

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
