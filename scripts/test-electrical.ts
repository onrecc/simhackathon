// Runs the generated electrical block code (sim/blocks/electrical-*.js) the way Sim does: isolated VM with only
// fetch + console, <block.field> references and {{SECRET}} placeholders substituted, live DigiKey lookups.
// Cases: a real v2 run (single-rail, legacy shapes) plus multi-rail power trees from many power sources.
// Exits 1 if any expectation fails.   npm run build:electrical && npm run test:electrical
import { readFile } from "node:fs/promises";
import vm from "node:vm";

function substitute(code: string, refs: Record<string, unknown>): string {
  return code
    .replace(/\{\{([A-Za-z_][A-Za-z0-9_]*)\}\}/g, (_, k) => JSON.stringify(process.env[k] ?? ""))
    .replace(/<([a-z0-9_]+(?:\.[A-Za-z0-9_]+)*)>/g, (m, ref) => (ref in refs ? JSON.stringify(refs[ref]) : m));
}

async function runBlock(name: string, refs: Record<string, unknown>) {
  const code = substitute(await readFile(`sim/blocks/${name}.js`, "utf8"), refs);
  const left = code.match(/<(requirementsagent|partsagent|start|rulessummary|codechecks|reviseagent|loadrules)[a-z0-9_.]*>/);
  if (left) throw new Error(`${name}: unresolved reference ${left[0]}`);
  const sandbox = vm.createContext({ fetch, console });
  return vm.runInContext(`(async () => {\n${code}\n})()`, sandbox, { timeout: 300_000 });
}

const run = JSON.parse(await readFile("samples/electrical/case-a-run.json", "utf8"));
const rules = [
  { rule_id: "R1", field: "stock", op: "gte", value: 1000, level: "red", reason: "no parts under 1k stock for a pilot build", active: true },
  { rule_id: "L-LDO-DROPOUT", scope: "block_type", field: "topology", op: "neq", value: "LDO", reason: "1S Li-ion with 3.3 V rail: LDO drops out", active: true },
];

let failed = 0;
const expect = (name: string, ok: boolean, info = "") => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${info ? ` (${info})` : ""}`);
  if (!ok) failed++;
};
const has = (r: any, rule: string, part?: string) => r.findings.some((f: any) => f.rule === rule && (!part || (f.part ?? "").includes(part)));
const reg = (r: any, rail: string) => r.regulators.find((x: any) => x.rail === rail)?.mpn;
const failedOn = (r: any, mpn: string, rule: string) => r.attempts.some((a: any) => a.mpn === mpn && a.failures.some((f: any) => f.rule === rule));

async function check(label: string, req: any, picks: any[], candidates: any, seed = "", ruleSet: any[] = rules) {
  const t0 = Date.now();
  const r: any = await runBlock("electrical-code-checks", {
    requirementsagent: req,
    "partsagent.picks": picks,
    "partsagent.rail_regulators": candidates,
    "start.seed_regulator": seed,
    "start.max_retries": 3,
    "rulessummary.result.rules": ruleSet,
  });
  console.log(`\n## ${label} (${Date.now() - t0} ms)\n${r.failure_text}`);
  return r;
}
const P = (refdes: string, mpn: string, rail?: string, qty = 1) => ({ refdes, mpn, qty_per_board: qty, role: "other", block_id: "x", manufacturer: "", reason: "", ...(rail ? { rail } : {}) });

// 1. Legacy single-rail shapes (real v2 run): unchanged behaviour.
const a = await check("case A, real v2 run (legacy single rail)", run.requirements, run.picks, run.regulator_candidates, run.seed_regulator);
expect("MCP1700 fails dropout at 3.75 V", failedOn(a, "MCP1700T-3302E/TT", "ldo_dropout") && a.attempts[0].failures.some((f: any) => f.expected.includes("3.75")));
expect("TPS63802DLAR chosen (legacy chosen_mpn)", a.chosen_mpn === "TPS63802DLAR");
expect("no red findings", a.electrical_pass === true, a.findings.map((f: any) => f.rule).join(","));
expect("charger/fuel gauge on battery, battery life computed", a.assignment["U5"] === "VIN" && typeof a.battery_hours === "number", `${a.battery_hours} h`);

// 2. Planted 5 V-only part on a 3.3 V-only board.
const b = await check("planted 5 V-only part, single rail", run.requirements, [...run.picks, P("U9", "MAX232ECWE+")], run.regulator_candidates);
expect("MAX232 flagged supply_range with a fix hint", has(b, "supply_range", "MAX232") && b.findings.find((f: any) => f.rule === "supply_range").expected.includes("no rail in the tree fits"));

// 3. 24 V industrial supply -> 5 V -> 3.3 V -> 1.8 V, MAX232 auto-assigned to 5 V.
const req24 = { power_source: "24 V DC industrial supply", vin_min_v: 18, vin_max_v: 30, rails: [{ name: "5V", v: 5, from: "VIN" }, { name: "3V3", v: 3.3, from: "5V" }, { name: "1V8", v: 1.8, from: "3V3", max_ma: 50 }], constraints: [] };
const c = await check("24 V DC, three cascaded rails", req24, [P("U1", "ESP32-S3-WROOM-1-N8R8"), P("U2", "MAX232ECWE+"), P("U3", "LSM6DSOXTR", "1V8")], [
  { rail: "5V", candidates: ["LM1117IMPX-5.0/NOPB", "AP63205WU-7"] },
  { rail: "3V3", candidates: ["MCP1700T-3302E/TT", "TPS62933DRLR"] },
  { rail: "1V8", candidates: ["TPS7A2018PDBVR"] },
], "", []);
expect("LM1117-5.0 fails vin_max (15 V < 30 V)", failedOn(c, "LM1117IMPX-5.0/NOPB", "vin_max"));
expect("5V rail: AP63205WU-7", reg(c, "5V") === "AP63205WU-7");
expect("MCP1700 fails current on 3V3 (ESP32 500 mA)", failedOn(c, "MCP1700T-3302E/TT", "current_derating"));
expect("3V3 rail: TPS62933DRLR fed from 5V", reg(c, "3V3") === "TPS62933DRLR");
expect("1V8 rail: TPS7A2018 from 3V3", reg(c, "1V8") === "TPS7A2018PDBVR");
expect("MAX232 auto-assigned to 5V, ESP32 to 3V3", c.assignment["U2"] === "5V" && c.assignment["U1"] === "3V3");
expect("5V load includes the 3V3 regulator's input current", c.rails.find((r: any) => r.name === "5V").peak_ma > 300, `${c.rails.find((r: any) => r.name === "5V").peak_ma} mA`);
expect("board passes", c.electrical_pass === true, c.findings.map((f: any) => f.rule).join(","));

// 4. Two AA cells (1.8-3.2 V) -> 3.3 V: a buck can't, a boost can.
const reqAA = { power_source: "2x AA alkaline", vin_min_v: 1.8, vin_max_v: 3.2, rail_v: 3.3, rail_max_ma: 40, battery_mah: 2000, runtime_h: 200, constraints: [] };
const d = await check("2x AA -> 3.3 V", reqAA, [P("U1", "NRF52832-QFAA-R")], ["TPS62840DLCR", "TPS61023DRLR"], "", []);
expect("buck TPS62840 rejected (can't step up)", failedOn(d, "TPS62840DLCR", "buck_headroom"));
expect("boost TPS61023 chosen", d.chosen_mpn === "TPS61023DRLR");
expect("battery life from 2000 mAh", typeof d.battery_hours === "number", `${d.battery_hours} h`);

// 5. PoE 48 V -> 5 V: 32 V buck rejected, 100 V buck passes.
const reqPoe = { power_source: "PoE 802.3af, 37-57 V", vin_min_v: 37, vin_max_v: 57, rails: [{ name: "5V", v: 5, max_ma: 400 }], constraints: [] };
const e = await check("PoE 48 V -> 5 V", reqPoe, [], [{ rail: "5V", candidates: ["AP63205WU-7", "LM5164DDAR"] }], "", []);
expect("AP63205 fails vin_max on 57 V", failedOn(e, "AP63205WU-7", "vin_max"));
expect("LM5164DDAR chosen", reg(e, "5V") === "LM5164DDAR");

// 6. USB-PD 20 V -> 12 V: boost rejected (direction), unknown buck looked up live on DigiKey.
const reqPd = { power_source: "USB-C PD 20 V", vin_min_v: 19, vin_max_v: 21, rails: [{ name: "12V", v: 12, max_ma: 1500 }], constraints: [] };
const f = await check("USB-PD 20 V -> 12 V", reqPd, [], [{ rail: "12V", candidates: ["TPS61088RHLR", "TPS56637RPAR"] }], "", []);
expect("boost TPS61088 rejected (can't step down)", failedOn(f, "TPS61088RHLR", "boost_direction") || failedOn(f, "TPS61088RHLR", "vin_max"));
expect("non-catalog buck checked from DigiKey parametrics", f.attempts.some((x: any) => x.mpn === "TPS56637RPAR" && x.failures.every((y: any) => y.rule !== "datasheet_facts")), f.attempts.map((x: any) => `${x.mpn}:${x.pass}`).join(" "));

// 7. Missing regulator for a rail is red.
const g = await check("rail without candidates", req24, [P("U1", "ESP32-S3-WROOM-1-N8R8")], [{ rail: "5V", candidates: ["AP63205WU-7"] }], "", []);
expect("no_regulator red on 3V3 and 1V8, pass false", has(g, "no_regulator") && g.pass === false && g.failed_rails.includes("3V3"));

// 8. Retry keeps passing rails and retries failed ones with a flat Revise list.
const h: any = await runBlock("electrical-code-checks-retry", {
  "codechecks.result": g,
  requirementsagent: req24,
  "partsagent.picks": [P("U1", "ESP32-S3-WROOM-1-N8R8")],
  "reviseagent.rail_regulators": ["TPS62933DRLR", "TPS7A2018PDBVR"],
  "start.max_retries": 3,
  "rulessummary.result.rules": [],
});
console.log(`\n## retry block\n${h.failure_text}`);
expect("retry: 5V kept, 3V3 = TPS62933, 1V8 = TPS7A2018 (TPS62933 needs >= 3.8 V in)", reg(h, "5V") === "AP63205WU-7" && reg(h, "3V3") === "TPS62933DRLR" && reg(h, "1V8") === "TPS7A2018PDBVR" && failedOn(h, "TPS62933DRLR", "vin_min") && h.pass === true);

// 9. Rules Summary with min_stock.
const rows = rules.map((r) => ({ id: r.rule_id, data: r }));
const m1: any = await runBlock("rules-summary-min-stock", { "loadrules.rows": rows, "start.min_stock": 100 });
expect("R1 value becomes 100", m1.rules.find((r: any) => r.rule_id === "R1").value === 100);
const m2: any = await runBlock("rules-summary-min-stock", { "loadrules.rows": rows, "start.min_stock": "" });
expect("empty min_stock keeps 1000", m2.rules.find((r: any) => r.rule_id === "R1").value === 1000);

console.log(failed ? `\n${failed} expectation(s) failed` : "\nall expectations passed");
process.exit(failed ? 1 : 0);
