// BOM CSV parsing + per-line DigiKey lookup. Output is the input to the review stage (scoring, alternates).
import { lookupMpn, search, type LookupResult, type PartRecord } from "./digikey.ts";

export interface BomLine {
  line: number;
  designators: string[];
  qtyPerBoard: number;
  manufacturer: string;
  mpn: string;
  description: string;
  footprint: string;
  dnp: boolean;
}

export interface BomLineLookup extends BomLine {
  requiredQty: number; // qtyPerBoard x buildQty
  lookup: LookupResult;
  issues: string[]; // data-quality notes found before/while looking up
}

/** Minimal RFC-4180-ish CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push(field), (field = "");
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field), rows.push(row), (row = []), (field = "");
    } else field += ch;
  }
  if (field || row.length) row.push(field), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const HEADER_ALIASES: Record<keyof Omit<BomLine, "line" | "dnp"> | "dnp", string[]> = {
  designators: ["designator", "designators", "reference", "references", "refdes", "ref"],
  qtyPerBoard: ["qty", "quantity", "qty per board"],
  manufacturer: ["manufacturer", "mfr", "mfg", "manufacturer name"],
  mpn: ["mpn", "manufacturer part number", "mfr part number", "mfr part #", "part number"],
  description: ["description", "value", "comment"],
  footprint: ["footprint", "package"],
  dnp: ["dnp", "do not populate", "do not place", "fitted"],
};

export function parseBom(text: string): BomLine[] {
  const [header, ...rows] = parseCsv(text);
  if (!header) return [];
  const h = header.map((c) => c.trim().toLowerCase());
  const col = (k: keyof typeof HEADER_ALIASES) => h.findIndex((c) => HEADER_ALIASES[k].includes(c));
  const idx = Object.fromEntries(Object.keys(HEADER_ALIASES).map((k) => [k, col(k as keyof typeof HEADER_ALIASES)]));
  const get = (r: string[], k: string) => (idx[k] >= 0 ? (r[idx[k]] ?? "").trim() : "");
  return rows.map((r, i) => {
    const dnpRaw = get(r, "dnp").toLowerCase();
    const designators = get(r, "designators").split(/[,\s]+/).filter(Boolean);
    return {
      line: i + 2, // 1-based, after header
      designators,
      qtyPerBoard: Number(get(r, "qtyPerBoard")) || designators.length || 1,
      manufacturer: get(r, "manufacturer"),
      mpn: get(r, "mpn"),
      description: get(r, "description"),
      footprint: get(r, "footprint"),
      dnp: ["dnp", "yes", "y", "true", "1", "x", "no fit", "nf"].includes(dnpRaw),
    };
  });
}

/** Look up every populated BOM line on DigiKey. Lines without an MPN get keyword candidates. */
/** "10k 0603" with no MPN: which ratings the BOM leaves open (so the replacement's ratings need confirming). */
export function vaguePassive(l: { designators: string[]; description: string; footprint: string }): string | undefined {
  const text = `${l.description} ${l.footprint}`;
  const ref = (l.designators[0] ?? "").toUpperCase();
  const isRes = /^R\d/.test(ref) || /\b(resistor|ohms?|Ω)\b/i.test(text) || /\b\d+(\.\d+)?\s*[kKM]?\s*(ohm|Ω|R)?\b.*\b(0201|0402|0603|0805|1206)\b/.test(text) && /^R/.test(ref);
  const isCap = /^C\d/.test(ref) || /\b(capacitor|\d+(\.\d+)?\s*[pnuµm]F)\b/i.test(text);
  if (!isRes && !isCap) return undefined;
  const missing: string[] = [];
  if (!/\d+(\.\d+)?\s*%/.test(text)) missing.push("tolerance");
  if (isRes && !/\d+(\.\d+)?\s*(m?W)\b|\b1\/\d+\s*W\b/i.test(text)) missing.push("power rating");
  if (isCap && !/\d+(\.\d+)?\s*V\b/i.test(text)) missing.push("voltage rating");
  if (isCap && !/\b(X5R|X7R|X7S|X6S|C0G|NP0|Y5V|electrolytic|tantalum|polymer)\b/i.test(text)) missing.push("dielectric/type");
  return missing.length ? `vague ${isRes ? "resistor" : "capacitor"}: BOM gives no ${missing.join(", ")}; confirm the replacement's ratings` : undefined;
}

export async function lookupBom(lines: BomLine[], buildQty = 1, concurrency = 4): Promise<BomLineLookup[]> {
  // Flag duplicate MPNs up front.
  const mpnCount = new Map<string, number>();
  for (const l of lines) if (l.mpn && !l.dnp) mpnCount.set(l.mpn.toUpperCase(), (mpnCount.get(l.mpn.toUpperCase()) ?? 0) + 1);

  const out: BomLineLookup[] = new Array(lines.length);
  let next = 0;
  async function worker() {
    while (next < lines.length) {
      const i = next++;
      const l = lines[i];
      const requiredQty = l.qtyPerBoard * buildQty;
      const issues: string[] = [];
      if (l.dnp) {
        out[i] = { ...l, requiredQty: 0, lookup: { query: l.mpn, match: "none", candidates: [] }, issues: ["DNP - skipped"] };
        continue;
      }
      if (!l.manufacturer) issues.push("missing manufacturer");
      if (l.mpn && (mpnCount.get(l.mpn.toUpperCase()) ?? 0) > 1) issues.push("duplicate MPN on another line");
      if (l.designators.length && l.designators.length !== l.qtyPerBoard) issues.push(`qty ${l.qtyPerBoard} != ${l.designators.length} designators`);

      let lookup: LookupResult;
      if (l.mpn) {
        lookup = await lookupMpn(l.mpn, requiredQty);
        const p = lookup.part;
        if (p && p.mpn.toUpperCase() !== l.mpn.toUpperCase() && p.digikeyPn?.toUpperCase() !== l.mpn.toUpperCase())
          issues.push(`MPN formatting differs (BOM: ${l.mpn}, DigiKey: ${p.mpn})`);
        const fold = (x: string) => x.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
        const bomMfr = fold(l.manufacturer).split(" ")[0];
        if (p && bomMfr && !fold(p.manufacturer).includes(bomMfr))
          issues.push(`manufacturer differs (BOM: ${l.manufacturer}, DigiKey: ${p.manufacturer})`);
        if (p && p.unitPrice === undefined) issues.push("no DigiKey pricing - not orderable right now");
        if (lookup.match === "fuzzy") issues.push(`MPN not found exactly; closest: ${lookup.candidates.slice(0, 3).map((c) => c.mpn).join(", ")}`);
        if (lookup.match === "none") issues.push("MPN not found on DigiKey");
      } else {
        issues.push("missing MPN - candidates from description");
        const vague = vaguePassive(l);
        if (vague) issues.push(vague);
        const q = [l.description, l.footprint.replace(/^[A-Z]+_/, "")].filter(Boolean).join(" ");
        let candidates: PartRecord[] = [];
        try {
          candidates = await search(q, 5, requiredQty);
          // Footprint text can over-constrain the keyword search; retry with the description alone.
          if (!candidates.length && l.description && q !== l.description) candidates = await search(l.description, 5, requiredQty);
        } catch (e) {
          issues.push(`search failed: ${e}`);
        }
        lookup = { query: q, match: "none", candidates };
      }
      out[i] = { ...l, requiredQty, lookup, issues };
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, worker));
  return out;
}
