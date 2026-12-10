// DigiKey CLI:
//   npm run dk -- part <MPN> [qty]                         one part, normalized
//   npm run dk -- search "<keywords>" [limit]              candidates for part selection
//   npm run dk -- subs <MPN>                                DigiKey substitutes
//   npm run dk -- bom <file.csv> [buildQty] [rules.json]   lookup + score every line -> out/<name>.lookup.json, out/<name>.score.json
//   npm run dk -- score <name.lookup.json> [rules.json]    re-score a saved lookup offline (no API calls)
//   npm run dk -- fix <name.lookup.json> [rules.json]      fix + re-check red lines -> out/<name>.fix.json, out/<name>.fixed.csv
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { lookupMpn, search, setCache, substitutes } from "./digikey.ts";
import { fileCache } from "./cache-node.ts";
import { lookupBom, parseBom, type BomLineLookup } from "./bom.ts";
import { scoreBom, type CompanyRule, type ScoredLine, type ScoreSummary } from "./score.ts";
import { fixBom, fixedBomCsv } from "./fix.ts";

setCache(fileCache);
const [cmd, arg, extra, extra2] = process.argv.slice(2);
const print = (x: unknown) => console.log(JSON.stringify(x, null, 2));

const ICON: Record<string, string> = { red: "🔴", yellow: "🟡", green: "🟢", skipped: "⚪" };

async function loadRules(path?: string): Promise<CompanyRule[]> {
  if (!path) return [];
  const data = JSON.parse(await readFile(path, "utf8"));
  return Array.isArray(data) ? data : (data.rules ?? []);
}

async function writeScore(stem: string, source: string, buildQty: number, lines: BomLineLookup[], rules: CompanyRule[]) {
  const { lines: scored, summary } = scoreBom(lines, rules);
  const file = `out/${stem}.score.json`;
  await writeFile(file, JSON.stringify({ source, buildQty, rules, generatedAt: new Date().toISOString(), summary, lines: scored }, null, 2));
  printScore(scored, summary);
  console.log(`\nwrote ${file}`);
}

function printScore(lines: ScoredLine[], s: ScoreSummary) {
  for (const l of lines) {
    const bad = l.signals.filter((x) => x.level !== "green").map((x) => `${x.signal}: ${x.reason}`);
    const cost = l.extendedCost !== undefined ? `$${l.extendedCost.toFixed(2)}` : "";
    console.log(`${ICON[l.overall]} ${String(l.line).padStart(3)} ${(l.mpn || "(no MPN)").padEnd(24)} ${cost.padStart(9)}  ${bad.join(" | ")}`);
  }
  console.log(`\n${ICON.red} ${s.red}  ${ICON.yellow} ${s.yellow}  ${ICON.green} ${s.green}  ${ICON.skipped} ${s.skipped}   total $${s.totalCost.toFixed(2)}${s.unpricedLines ? ` (+${s.unpricedLines} unpriced lines)` : ""}`);
}

try {
  if (cmd === "part" && arg) print(await lookupMpn(arg, Number(extra) || 1));
  else if (cmd === "search" && arg) print(await search(arg, Number(extra) || 10));
  else if (cmd === "subs" && arg) print(await substitutes(arg));
  else if (cmd === "bom" && arg) {
    const buildQty = Number(extra) || 1;
    const lines = parseBom(await readFile(arg, "utf8"));
    const results = await lookupBom(lines, buildQty);
    await mkdir("out", { recursive: true });
    const stem = basename(arg).replace(/\.csv$/i, "");
    await writeFile(`out/${stem}.lookup.json`, JSON.stringify({ bom: arg, buildQty, generatedAt: new Date().toISOString(), lines: results }, null, 2));
    console.log(`wrote out/${stem}.lookup.json\n`);
    await writeScore(stem, arg, buildQty, results, await loadRules(extra2));
  } else if (cmd === "score" && arg) {
    const saved = JSON.parse(await readFile(arg, "utf8")) as { bom: string; buildQty: number; lines: BomLineLookup[] };
    await mkdir("out", { recursive: true });
    await writeScore(basename(arg).replace(/\.lookup\.json$/i, ""), arg, saved.buildQty, saved.lines, await loadRules(extra));
  } else if (cmd === "fix" && arg) {
    const saved = JSON.parse(await readFile(arg, "utf8")) as { bom: string; buildQty: number; lines: BomLineLookup[] };
    const rules = await loadRules(extra);
    const stem = basename(arg).replace(/\.lookup\.json$/i, "");
    const t0 = Date.now();
    const report = await fixBom(saved.lines, saved.buildQty, rules);
    await mkdir("out", { recursive: true });
    await writeFile(`out/${stem}.fix.json`, JSON.stringify({ source: arg, generatedAt: new Date().toISOString(), ...report }, null, 2));
    await writeFile(`out/${stem}.fixed.csv`, fixedBomCsv(saved.lines, report));
    for (const f of report.lines) {
      const to = f.after ? ` -> ${f.after.mpn} (${f.after.manufacturer}) ${ICON[f.after.overall]}` : "";
      const why = f.status === "needs_review" ? `  ${f.attempts.map((a) => a.reason).join(" / ")}` : f.status === "fixed" ? `  ${f.attempts.at(-1)?.reason}` : "";
      console.log(`${ICON[f.before.overall]} ${String(f.line).padStart(3)} ${f.status.padEnd(12)} ${(f.before.mpn || "(no MPN)").padEnd(22)}${to}${why}`);
    }
    const s = report.summary;
    console.log(`\nred ${s.redBefore} -> ${s.redAfter} | fixed ${s.fixed}, normalized ${s.normalized}, needs review ${s.needs_review}, unchanged ${s.unchanged} | picker: ${report.claudeUsed ? "Claude" : "auto"} | ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    console.log(`wrote out/${stem}.fix.json, out/${stem}.fixed.csv`);
  } else {
    console.error(
      'usage: npm run dk -- part <MPN> [qty] | search "<keywords>" [limit] | subs <MPN> | bom <file.csv> [buildQty] [rules.json] | score <x.lookup.json> [rules.json] | fix <x.lookup.json> [rules.json]',
    );
    process.exit(1);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
