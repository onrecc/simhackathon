// Runs the generated Sim block code (sim/blocks/*.js) the way Sim does: in an isolated VM (no process,
// no require, no imports), with <block.field> references and {{SECRET}} placeholders substituted.
// The "Pick Part" Agent block is stood in for by Claude via the Anthropic SDK with the exact same prompt.
//   npm run build:sim && npm run test:sim [-- samples/demo-bom.csv 100 samples/company-rules.json]
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";

// The blocks' persistent cache needs a Sim workspace API key; locally fall back to SIM_API_KEY from .env.
process.env.SIM_CACHE_KEY ||= process.env.SIM_API_KEY ?? "";

const [bomPath = "samples/demo-bom.csv", qty = "100", rulesPath = "samples/company-rules.json"] = process.argv.slice(2);

function substitute(code: string, refs: Record<string, unknown>): string {
  return code
    .replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_, k) => JSON.stringify(process.env[k] ?? ""))
    .replace(/<([a-z0-9_]+(?:\.[A-Za-z0-9_]+)+)>/g, (m, ref) => (ref in refs ? JSON.stringify(refs[ref]) : m));
}

async function runBlock(name: string, refs: Record<string, unknown>) {
  const code = substitute(await readFile(`sim/blocks/${name}.js`, "utf8"), refs);
  const left = code.match(/<[a-z0-9_]+\.[A-Za-z0-9_.]+>/);
  if (left) throw new Error(`${name}: unresolved reference ${left[0]}`);
  // Only what Sim's Function isolate is known to provide (no URLSearchParams/Headers/Response/setTimeout).
  const sandbox = vm.createContext({ fetch, console });
  return vm.runInContext(`(async () => {\n${code}\n})()`, sandbox, { timeout: 300_000 });
}

const Pick = z.object({ choice_mpn: z.string(), reason: z.string(), fit_risks: z.array(z.string()) });
const client = new Anthropic();
async function agentPick(prompt: string): Promise<string> {
  const r = await client.beta.messages.parse({
    model: "claude-opus-5-5",
    max_tokens: 16000,
    thinking: { type: "adaptive" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: "You are a senior hardware component engineer reviewing a production BOM. You only choose parts from the candidate list you are given.",
    messages: [{ role: "user", content: prompt }],
    output_config: { effort: "low", format: betaZodOutputFormat(Pick) },
  });
  if (r.stop_reason === "refusal" || !r.parsed_output) return JSON.stringify({ choice_mpn: "NONE", reason: `no pick (${r.stop_reason})`, fit_risks: [] });
  return JSON.stringify(r.parsed_output); // Sim hands the agent's answer over as <pickpart.content>
}

const t0 = Date.now();
const rules = JSON.parse(await readFile(rulesPath, "utf8")).map((data: unknown, i: number) => ({ id: `row_${i}`, data })); // Sim Table row shape
const bomCsv = await readFile(bomPath, "utf8");

const prepared: any = await runBlock("prepare", { "start.bom_csv": bomCsv, "start.build_qty": qty, "loadrules.rows": rules });
console.log(prepared.log.filter((l: string) => !l.startsWith("line ")).join("\n"));

const results: unknown[] = [];
for (const item of prepared.redLines) {
  const content = await agentPick(item.prompt);
  const re: any = await runBlock("recheck", { "eachredline.currentItem": item, "pickpart.content": content, "loadrules.rows": rules });
  console.log(`line ${re.line}: ${re.status}${re.after ? ` -> ${re.after.mpn} (${re.after.overall})` : ""} | ${re.attempts[0]?.reason}`);
  results.push({ pickpart: { content }, recheck: { result: re } }); // grouped per iteration, like Sim's loop results
}

const final: any = await runBlock("finalize", { "prepare.result": prepared, "eachredline.results": results });
console.log(`\nstatus ${final.status} | red ${final.summary.redBefore} -> ${final.summary.redAfter} | fixed ${final.summary.fixed}, normalized ${final.summary.normalized}, needs review ${final.summary.needs_review} | ${((Date.now() - t0) / 1000).toFixed(0)} s`);
console.log(final.log.filter((l: string) => l.startsWith("total") || l.startsWith("prepare")).join("\n"));
const s = final.summary;
console.log(`cost at build qty ${s.buildQty}: before $${s.costBefore} -> after $${s.buildCost} ($${s.costPerBoard}/board, delta $${s.costDelta}, ${s.unpricedLines} unpriced)`);
const NEW_SIGNALS = ["reach", "export", "handling"];
for (const l of prepared.scored as any[]) {
  const extra = l.signals.filter((x: any) => (NEW_SIGNALS.includes(x.signal) && x.level !== "green") || /vague/.test(x.reason));
  if (extra.length) console.log(`line ${l.line} ${l.mpn || "(no MPN)"}: ${extra.map((x: any) => `${x.level} ${x.signal}: ${x.reason}`).join(" | ")}`);
}
