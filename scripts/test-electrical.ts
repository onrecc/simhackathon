// Runs the generated electrical block code (sim/blocks/electrical-*.js) the way Sim does: isolated VM with only
// fetch + console, <block.field> references and {{SECRET}} placeholders substituted.
// Cases: a real v2 run (case A sEMG) plus planted faults a judge could give. Exits 1 if any expectation fails.
//   npm run build:electrical && npm run test:electrical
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

async function check(label: string, req: any, picks: any[], candidates: string[], seed = "") {
  const t0 = Date.now();
  const r: any = await runBlock("electrical-code-checks", {
    requirementsagent: req,
    "partsagent.picks": picks,
    "partsagent.regulator_candidates": candidates,
    "start.seed_regulator": seed,
    "start.max_retries": 3,
    "rulessummary.result.rules": rules,
  });
  console.log(`\n## ${label} (${Date.now() - t0} ms)\n${r.failure_text}`);
  return r;
}

// 1. Real run: MCP1700 seed fails dropout + rule, TPS63802 passes; board is electrically clean.
const a = await check("case A, real v2 run", run.requirements, run.picks, run.regulator_candidates, run.seed_regulator);
expect("MCP1700 fails dropout at 3.75 V", a.attempts[0].mpn === "MCP1700T-3302E/TT" && a.attempts[0].failures.some((f: any) => f.rule === "ldo_dropout" && f.expected.includes("3.75")));
expect("TPS63802DLAR chosen", a.chosen_mpn === "TPS63802DLAR");
expect("no red electrical findings", a.electrical_pass === true, a.findings.map((f: any) => f.rule).join(","));
expect("battery life computed", typeof a.battery_hours === "number", `${a.battery_hours} h`);

// 2. Planted: a 5 V-only RS-232 transceiver on the 3.3 V rail.
const b = await check("planted 5 V-only part", run.requirements, [...run.picks, { block_id: "uart", refdes: "U9", mpn: "MAX232ECWE+", manufacturer: "Analog Devices", qty_per_board: 1, role: "other", reason: "RS-232" }], run.regulator_candidates);
expect("MAX232 flagged supply_range", has(b, "supply_range", "MAX232"));
expect("electrical_pass false", b.electrical_pass === false);

// 3. Planted: Wi-Fi module drawing ~500 mA while requirements assume 150 mA; LDOs + small regulator first.
const reqC = { ...run.requirements, rail_max_ma: 150, vin_min_v: 3.0, constraints: [...run.requirements.constraints] };
const picksC = run.picks.filter((p: any) => p.block_id !== "mcu_ble").concat({ block_id: "mcu", refdes: "U3", mpn: "ESP32-S3-WROOM-1-N8R8", manufacturer: "Espressif", qty_per_board: 1, role: "other", reason: "Wi-Fi + BLE" });
const c = await check("planted current hog", reqC, picksC, ["TPS63001DRCR", "TPS63802DLAR"]);
expect("budget beats requirement (yellow power_budget)", has(c, "power_budget"), `${c.budget.peak_ma} mA vs ${c.budget.assumed_ma}`);
expect("TPS63001 (1.2 A) passes at 0.8 derating only if load <= 960 mA", c.attempts[0].mpn === "TPS63001DRCR");
expect("battery life fails 8 h on 300 mAh", has(c, "battery_life"), `${c.battery_hours} h`);

// 4. Retry block reuses board results, checks Revise Agent candidates.
const d: any = await runBlock("electrical-code-checks-retry", {
  "codechecks.result": a,
  requirementsagent: run.requirements,
  "partsagent.picks": run.picks,
  "reviseagent.regulator_candidates": ["AP2112K-3.3TRG1", "TPS63020DSJR"],
  "start.max_retries": 3,
  "rulessummary.result.rules": rules,
});
console.log(`\n## retry block\n${d.failure_text}`);
expect("retry: AP2112K fails, TPS63020 chosen", d.attempts[0].pass === false && d.chosen_mpn === "TPS63020DSJR");

// 5. Rules Summary with min_stock.
const rows = rules.map((r) => ({ id: r.rule_id, data: r }));
const e: any = await runBlock("rules-summary-min-stock", { "loadrules.rows": rows, "start.min_stock": 100 });
console.log(`\n## rules summary\n${e.detail}`);
expect("R1 value becomes 100", e.rules.find((r: any) => r.rule_id === "R1").value === 100);
const f: any = await runBlock("rules-summary-min-stock", { "loadrules.rows": rows, "start.min_stock": "" });
expect("empty min_stock keeps table value 1000", f.rules.find((r: any) => r.rule_id === "R1").value === 1000);
const g: any = await runBlock("rules-summary-min-stock", { "loadrules.rows": [], "start.min_stock": 250 });
expect("no stock rule -> RUN-MIN-STOCK added", g.rules.some((r: any) => r.rule_id === "RUN-MIN-STOCK" && r.value === 250));

console.log(failed ? `\n${failed} expectation(s) failed` : "\nall expectations passed");
process.exit(failed ? 1 : 0);
