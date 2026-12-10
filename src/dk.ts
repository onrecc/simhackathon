// DigiKey CLI:
//   npm run dk -- part <MPN> [qty]                   one part, normalized
//   npm run dk -- search "<keywords>" [limit]        candidates for part selection
//   npm run dk -- subs <MPN>                          DigiKey substitutes
//   npm run dk -- bom <file.csv> [buildQty]          every BOM line -> out/<name>.lookup.json
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { lookupMpn, search, substitutes } from "./digikey.ts";
import { lookupBom, parseBom } from "./bom.ts";

const [cmd, arg, extra] = process.argv.slice(2);
const print = (x: unknown) => console.log(JSON.stringify(x, null, 2));

try {
  if (cmd === "part" && arg) print(await lookupMpn(arg, Number(extra) || 1));
  else if (cmd === "search" && arg) print(await search(arg, Number(extra) || 10));
  else if (cmd === "subs" && arg) print(await substitutes(arg));
  else if (cmd === "bom" && arg) {
    const buildQty = Number(extra) || 1;
    const lines = parseBom(await readFile(arg, "utf8"));
    const results = await lookupBom(lines, buildQty);
    await mkdir("out", { recursive: true });
    const file = `out/${basename(arg).replace(/\.csv$/i, "")}.lookup.json`;
    await writeFile(file, JSON.stringify({ bom: arg, buildQty, generatedAt: new Date().toISOString(), lines: results }, null, 2));
    for (const r of results) {
      const p = r.lookup.part;
      const status = r.dnp
        ? "DNP"
        : p
          ? `${p.lifecycle}, stock ${p.stock}/${r.requiredQty}, ${p.unitPrice !== undefined ? `$${p.unitPrice}` : "no price"}, lead ${p.leadWeeks ?? "?"}w`
          : `${r.lookup.match} (${r.lookup.candidates.length} candidates)`;
      console.log(`${String(r.line).padStart(3)} ${(r.mpn || r.description).padEnd(28)} ${status}${r.issues.length ? `  ! ${r.issues.join("; ")}` : ""}`);
    }
    console.log(`\nwrote ${file}`);
  } else {
    console.error('usage: npm run dk -- part <MPN> [qty] | search "<keywords>" [limit] | subs <MPN> | bom <file.csv> [buildQty]');
    process.exit(1);
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
