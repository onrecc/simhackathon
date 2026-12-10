// Cached datasheet facts for 3.3 V regulator candidates (source: each part's datasheet; not live).
const PART_FACTS = {
  "MCP1700T-3302E/TT": { manufacturer: "Microchip", topology: "LDO", vout: 3.3, dropout_v: 0.35, dropout_formula: "VR*1.03+VDO", vin_max: 6.0, iout_ma: 250, iq_ua: 1.6, datasheet: "https://ww1.microchip.com/downloads/en/DeviceDoc/MCP1700-Low-Quiescent-Current-LDO-20001826E.pdf" },
  "TPS7A2033PDBVR": { manufacturer: "Texas Instruments", topology: "LDO", vout: 3.3, dropout_v: 0.14, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 300, iq_ua: 6.5, datasheet: "https://www.ti.com/lit/ds/symlink/tps7a20.pdf" },
  "AP2112K-3.3TRG1": { manufacturer: "Diodes Incorporated", topology: "LDO", vout: 3.3, dropout_v: 0.4, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 600, iq_ua: 55, datasheet: "https://www.diodes.com/assets/Datasheets/AP2112.pdf" },
  "TPS63802DLAR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.3, vin_max: 5.5, iout_ma: 2000, iq_ua: 11, datasheet: "https://www.ti.com/lit/ds/symlink/tps63802.pdf" },
  "TPS63020DSJR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.8, vin_max: 5.5, iout_ma: 3000, iq_ua: 25, datasheet: "https://www.ti.com/lit/ds/symlink/tps63020.pdf" },
  "TPS63001DRCR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.8, vin_max: 5.5, iout_ma: 1200, iq_ua: 50, datasheet: "https://www.ti.com/lit/ds/symlink/tps63001.pdf" },
};
// Cached DigiKey snapshot used only when the live lookup fails (from team runs today).
const DK_CACHE = {
  "TPS63020DSJR": { mpn: "TPS63020DSJR", manufacturer: "Texas Instruments", lifecycle: "active", lifecycleRaw: "Active", stock: 0, leadWeeks: 26, rohs: "ROHS3 Compliant", source: "cache" },
};
// Code check (plain code, no AI): regulator dropout / input range + current derating.
function checkRegulator(mpn, req, rules) {
  const f = PART_FACTS[mpn];
  if (!f) return { mpn, pass: false, failures: [{ rule: "datasheet_facts", expected: "part in facts list", actual: "unknown part", source: "facts" }] };
  const vmin = Number(req.vin_min_v), vmax = Number(req.vin_max_v), ima = Number(req.rail_max_ma) || 0; const fails = [];
  if (f.topology === "LDO") {
    const need = f.dropout_formula === "VR*1.03+VDO" ? f.vout * 1.03 + f.dropout_v : f.vout + f.dropout_v;
    const needR = Math.round(need * 100) / 100;
    if (vmin < need) fails.push({ rule: "ldo_dropout", expected: "Vbat_min >= " + needR + " V (" + f.dropout_formula + ")", actual: "Vbat_min " + vmin + " V", source: f.datasheet });
    if (vmax > f.vin_max) fails.push({ rule: "vin_max", expected: "<= " + f.vin_max + " V", actual: vmax + " V", source: f.datasheet });
  } else {
    if (!(f.vin_min <= vmin && vmax <= f.vin_max)) fails.push({ rule: "vin_range", expected: f.vin_min + "-" + f.vin_max + " V", actual: vmin + "-" + vmax + " V", source: f.datasheet });
  }
  if (ima > 0.8 * f.iout_ma) fails.push({ rule: "current_derating", expected: "I_load <= 0.8 x " + f.iout_ma + " mA", actual: ima + " mA", source: f.datasheet });
  for (const r of rules || []) { if (r.active === false || r.scope !== "block_type" || r.field !== "topology") continue;
    if (r.op === "neq" && String(f.topology).toLowerCase() === String(r.value).toLowerCase()) fails.push({ rule: "rule:" + r.rule_id, expected: "topology != " + r.value, actual: f.topology, source: "company_rules: " + r.reason }); }
  return { mpn, topology: f.topology, pass: fails.length === 0, failures: fails };
}

const req = $ref.requirementsagent;
const rules = $ref.rulessummary.result.rules || [];
const maxTries = Number($ref.start.max_retries) || 3;
const seed = String($ref.start.seed_regulator || '').trim();
const agentCands = ($ref.reviseagent.regulator_candidates || []);
const cands = ((seed && false) ? [seed] : []).concat(agentCands.filter(m => m !== seed)).slice(0, maxTries + ((seed && false) ? 1 : 0));
const attempts = [];
let chosen = null;
for (const mpn of cands) { const c = checkRegulator(mpn, req, rules); attempts.push(c); if (c.pass) { chosen = c; break; } }
const lines = attempts.map((a, i) => "attempt " + (i + 1) + ": " + a.mpn + (a.mpn === seed ? " (from case input)" : "") + " " + (a.pass ? "PASS" : "FAIL " + a.failures.map(f => f.rule + " need " + f.expected + ", got " + f.actual).join("; ")));
return { log_status: chosen ? "passed" : "failed", pass: !!chosen, chosen_mpn: chosen ? chosen.mpn : null, attempts, failure_text: lines.join("\n"), detail: lines.join(" | ") };
