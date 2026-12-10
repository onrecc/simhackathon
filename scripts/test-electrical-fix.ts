// Runs the generated electrical fix-loop blocks (sim/blocks/electrical-fix-*.js) the way Sim does: isolated VM,
// <block.field> references and {{SECRET}} placeholders substituted, live DigiKey lookups. Exits 1 on any failure.
//   npm run build:electrical-fix && npm run test:electrical-fix
import { readFile } from "node:fs/promises";
import vm from "node:vm";

function substitute(code: string, refs: Record<string, unknown>): string {
  return code
    .replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_, k) => JSON.stringify(process.env[k] ?? ""))
    .replace(/<([a-z0-9_]+(?:\.[A-Za-z0-9_]+)*)>/g, (m, ref) => (ref in refs ? JSON.stringify(refs[ref] ?? null) : m));
}
async function runBlock(name: string, refs: Record<string, unknown>) {
  const code = substitute(await readFile(`sim/blocks/electrical-fix-${name}.js`, "utf8"), refs);
  const left = code.match(/<(requirementsagent|partsagent|start|rulessummary|codechecks|reviseagent\d|electrical\w+)[a-z0-9_.]*>/);
  if (left) throw new Error(`${name}: unresolved reference ${left[0]}`);
  return vm.runInContext(`(async () => {\n${code}\n})()`, vm.createContext({ fetch, console }), { timeout: 300_000 });
}

let failed = 0;
const expect = (name: string, ok: boolean, info = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${info ? ` (${info})` : ""}`);
  if (!ok) failed++;
};
const P = (refdes: string, mpn: string, rail?: string, qty = 1) => ({ refdes, mpn, qty_per_board: qty, role: "other", block_id: "x", manufacturer: "", reason: "", ...(rail ? { rail } : {}) });
const reds = (r: any) => r.findings.filter((f: any) => f.level === "red").map((f: any) => `${f.rule}${f.part ? ` ${f.part}` : ""}`).join(", ");

async function pipeline(label: string, req: any, picks: any[], cands: any, seed = "", rules: any[] = []) {
  const base = { requirementsagent: req, "partsagent.picks": picks, "partsagent.rail_regulators": cands, "start.seed_regulator": seed, "start.max_retries": 3, "rulessummary.result.rules": rules };
  const cc: any = await runBlock("code-checks", base);
  const af: any = await runBlock("electrical-autofix", { ...base, "codechecks.result": cc });
  console.log(`\n## ${label}\nbefore: ${cc.electrical_pass ? "pass" : `RED ${reds(cc)}`}\n${af.failure_text.split("\n").filter((l: string) => /^(electrical|FIX)/.test(l)).join("\n")}\nhistory: ${af.history.join(" | ")}`);
  return { cc, af, base };
}

const run = JSON.parse(await readFile("samples/electrical/case-a-run.json", "utf8"));
const rulesA = [{ rule_id: "L-LDO-DROPOUT", scope: "block_type", field: "topology", op: "neq", value: "LDO", reason: "1S Li-ion with 3.3 V rail: LDO drops out", active: true }];

// 1. The planted problem: a 5 V-only RS-232 driver on a 1S Li-ion / 3.3 V board. No rail fits -> add 5V + boost.
const a = await pipeline("planted 5 V-only MAX232 on the case A board", run.requirements, [...run.picks, P("U9", "MAX232ECWE+")], run.regulator_candidates, run.seed_regulator, rulesA);
expect("checks catch it (supply_range MAX232)", !a.cc.electrical_pass && a.cc.findings.some((f: any) => f.rule === "supply_range" && f.part.includes("MAX232")));
expect("auto-fix adds a 5V rail", a.af.requirements.rails.some((r: any) => r.name === "5V" && r.v === 5));
expect("MAX232 moved to 5V", a.af.picks.find((p: any) => p.refdes === "U9").rail === "5V" && a.af.assignment.U9 === "5V");
expect("5V rail has a passing regulator", !!a.af.regulators.find((r: any) => r.rail === "5V"), a.af.regulators.map((r: any) => `${r.rail}=${r.mpn}`).join(" "));
expect("electrical checks pass after the fix", a.af.electrical_pass === true && a.af.fixed === true, reds(a.af));

// 1b. Same, but the Parts Agent already picked a 5 V boost as a part: reuse it, no second 5 V regulator.
const a2 = await pipeline("MAX232 + a 5 V boost already in the picks", run.requirements, [...run.picks, P("U9", "MAX232ECWE+"), P("U10", "TPS61023DRLR")], run.regulator_candidates, run.seed_regulator, rulesA);
expect("5V uses the picked U10 TPS61023DRLR", a2.af.regulators.find((r: any) => r.rail === "5V")?.mpn === "TPS61023DRLR", a2.af.regulators.map((r: any) => `${r.rail}=${r.mpn}`).join(" "));
const bom2a: any = await runBlock("build-bom", { "electricalautofix.result": a2.af, "electricalfix1.result": null, "electricalfix2.result": null, "start.build_qty": 10 });
expect("BOM: one 5V regulator, keeps refdes U10", bom2a.lines.filter((l: any) => l.rail === "5V" && l.role === "regulator").length === 1 && bom2a.lines.some((l: any) => l.refdes === "U10" && l.role === "regulator") && a2.af.electrical_pass === true, bom2a.lines.filter((l: any) => l.role === "regulator").map((l: any) => `${l.refdes} ${l.mpn} ${l.rail}`).join("; "));

// 2. IC placed on the wrong rail (ESP32-S3 on 5V in a 24 V tree): move it to 3V3.
const req24 = { power_source: "24 V DC industrial supply", vin_min_v: 18, vin_max_v: 30, rails: [{ name: "5V", v: 5, from: "VIN" }, { name: "3V3", v: 3.3, from: "5V" }], constraints: [] };
const b = await pipeline("ESP32-S3 wired to the 5 V rail", req24, [P("U1", "ESP32-S3-WROOM-1-N8R8", "5V"), P("U2", "LSM6DSOXTR", "3V3")], [{ rail: "5V", candidates: ["AP63205WU-7"] }, { rail: "3V3", candidates: ["MCP1700T-3302E/TT"] }]);
expect("checks catch it", b.cc.findings.some((f: any) => f.rule === "supply_range" && f.part.includes("ESP32")));
expect("ESP32 moved to 3V3", b.af.picks.find((p: any) => p.refdes === "U1").rail === "3V3");
expect("3V3 regulator re-picked for the ESP32 load (MCP1700 250 mA too small)", b.af.regulators.find((r: any) => r.rail === "3V3")?.mpn !== "MCP1700T-3302E/TT", b.af.regulators.map((r: any) => `${r.rail}=${r.mpn}`).join(" "));
expect("passes", b.af.electrical_pass === true, reds(b.af));

// 3. A rail nobody proposed a regulator for.
const c = await pipeline("1V8 rail without regulator candidates", { ...req24, rails: [...req24.rails, { name: "1V8", v: 1.8, from: "3V3", max_ma: 50 }] }, [P("U1", "ESP32-S3-WROOM-1-N8R8")], [{ rail: "5V", candidates: ["AP63205WU-7"] }, { rail: "3V3", candidates: ["TPS62933DRLR"] }]);
expect("no_regulator caught", c.cc.failed_rails.includes("1V8"));
expect("1V8 regulator picked from the catalog", !!c.af.regulators.find((r: any) => r.rail === "1V8") && c.af.electrical_pass === true, reds(c.af));

// 4. What code can't fix: a 6.3 V cap on the 5 V rail. Revise Agent patch swaps it; a swap to an unknown MPN is refused.
const d = await pipeline("6.3 V cap on the 5 V rail", req24, [P("U1", "ESP32-S3-WROOM-1-N8R8", "3V3"), P("C1", "CL10A106MQ8NNNC", "5V")], [{ rail: "5V", candidates: ["AP63205WU-7"] }, { rail: "3V3", candidates: ["TPS62933DRLR"] }]);
expect("cap_voltage caught, auto-fix leaves it red", d.af.electrical_pass === false && d.af.findings.some((f: any) => f.rule === "cap_voltage"), reds(d.af));
expect("revise brief names the cap", d.af.revise_brief.includes("cap_voltage") && d.af.revise_brief.includes("C1"));
const patch = { rail_regulators: [], part_swaps: [{ refdes: "C1", mpn: "CL10A106KP8NNNC", manufacturer: "Samsung", reason: "10 V rating, same 0603 10 uF" }, { refdes: "U1", mpn: "NOT-A-REAL-PART-123", reason: "test" }], rail_moves: [], add_rails: [], reason: "upsize the cap voltage" };
const e: any = await runBlock("electrical-apply-1", { ...d.base, "electricalautofix.result": d.af, "reviseagent1.rail_regulators": patch.rail_regulators, "reviseagent1.part_swaps": patch.part_swaps, "reviseagent1.rail_moves": patch.rail_moves, "reviseagent1.add_rails": patch.add_rails, "reviseagent1.reason": patch.reason });
console.log(`\n## Revise patch on the cap\n${e.failure_text.split("\n").slice(0, 4).join("\n")}\nhistory: ${e.history.join(" | ")}`);
expect("unknown MPN swap refused", e.history.some((h: string) => h.includes("NOT-A-REAL-PART-123")) && e.picks.find((p: any) => p.refdes === "U1").mpn === "ESP32-S3-WROOM-1-N8R8");
expect("cap swapped and board passes", e.picks.find((p: any) => p.refdes === "C1").mpn === "CL10A106KP8NNNC" && e.electrical_pass === true, reds(e));

// 5. Build BOM takes the last result that ran (Fix 2 didn't run -> null).
const bom: any = await runBlock("build-bom", { "electricalautofix.result": a.af, "electricalfix1.result": null, "electricalfix2.result": null, "start.build_qty": 10 });
console.log(`\n## Build BOM (case 1)\n${bom.detail}\n${bom.csv}`);
expect("BOM has both regulators and U9 on 5V", bom.regulators.length === 2 && bom.lines.some((l: any) => l.refdes === "U9" && l.rail === "5V") && bom.electrical_pass === true);
const bom2: any = await runBlock("build-bom", { "electricalautofix.result": d.af, "electricalfix1.result": e, "electricalfix2.result": null, "start.build_qty": 10 });
expect("BOM uses Fix 1 over Auto Fix", bom2.lines.some((l: any) => l.mpn === "CL10A106KP8NNNC") && bom2.electrical_fixes.length >= 1);

console.log(failed ? `\n${failed} expectation(s) failed` : "\nall expectations passed");
process.exit(failed ? 1 : 0);
