// Electrical design checks for the HW Design Pipeline (plain code, no AI). Pure: no I/O.
// Drop-in successor to the "Code Checks" Function block: same regulator loop and output fields
// (pass, chosen_mpn, attempts, failure_text, detail, log_status), plus board-level checks:
//   1. supply_range    every IC's supply range contains the voltage of the rail it sits on
//   2. power_budget    sum of peak load currents on the 3.3 V rail; the regulator is checked against the
//                      larger of this and the requirements' rail_max_ma (Claude's estimate)
//   3. regulator       LDO dropout / switcher input range / current derating / topology rules (as before)
//   4. battery_life    capacity x 0.8 / average battery current >= target runtime (parsed from requirements)
//   5. cap_voltage     capacitor rated voltage >= 1.5 x the rail it is on
// Facts come from a curated table (datasheet values) first, then DigiKey parametrics when the caller
// supplies them; anything unknown is reported as "unverified", never silently passed.

// ---------- types ----------

export interface Requirements {
  power_source?: string;
  vin_min_v: number;
  vin_max_v: number;
  rail_v: number;
  rail_max_ma: number;
  interfaces?: string[];
  constraints?: string[];
}

export interface Pick {
  refdes: string;
  mpn: string;
  manufacturer?: string;
  qty_per_board?: number;
  block_id?: string;
  role?: string;
}

export interface Finding {
  rule: string;
  part?: string; // "U3 NRF52832-QFAA-R"
  expected: string;
  actual: string;
  source: string;
  level: "red" | "yellow";
}

export interface RegulatorAttempt {
  mpn: string;
  topology?: string;
  pass: boolean;
  failures: Omit<Finding, "level" | "part">[];
}

/** What a DigiKey lookup gives us (PartRecord subset). */
export interface DistributorPart {
  mpn: string;
  category?: string;
  description?: string;
  parameters: Record<string, string>;
}

type Rail = "rail" | "vbat" | "vbus" | "none";

interface LoadFacts {
  rail: Rail;
  vmin?: number;
  vmax?: number;
  i_avg_ma?: number; // typical average while operating (streaming)
  i_peak_ma?: number; // worst case simultaneous peak
  source: string;
}

export interface RegFacts {
  manufacturer: string;
  topology: "LDO" | "buck-boost" | "buck" | "boost";
  vout: number;
  dropout_v?: number;
  dropout_formula?: "VR*1.03+VDO" | "VOUT+VDO";
  vin_min?: number;
  vin_max: number;
  iout_ma: number;
  iq_ua: number;
  datasheet: string;
}

export interface CompanyRule {
  rule_id: string;
  scope?: string;
  field: string;
  op: string;
  value: unknown;
  reason?: string;
  active?: boolean;
}

// ---------- facts ----------

/** Same values as the Code Checks block in HW Design Pipeline v2 (datasheet facts, cached). */
export const REGULATORS: Record<string, RegFacts> = {
  "MCP1700T-3302E/TT": { manufacturer: "Microchip", topology: "LDO", vout: 3.3, dropout_v: 0.35, dropout_formula: "VR*1.03+VDO", vin_max: 6.0, iout_ma: 250, iq_ua: 1.6, datasheet: "https://ww1.microchip.com/downloads/en/DeviceDoc/MCP1700-Low-Quiescent-Current-LDO-20001826E.pdf" },
  "TPS7A2033PDBVR": { manufacturer: "Texas Instruments", topology: "LDO", vout: 3.3, dropout_v: 0.14, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 300, iq_ua: 6.5, datasheet: "https://www.ti.com/lit/ds/symlink/tps7a20.pdf" },
  "AP2112K-3.3TRG1": { manufacturer: "Diodes Incorporated", topology: "LDO", vout: 3.3, dropout_v: 0.4, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 600, iq_ua: 55, datasheet: "https://www.diodes.com/assets/Datasheets/AP2112.pdf" },
  "TPS63802DLAR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.3, vin_max: 5.5, iout_ma: 2000, iq_ua: 11, datasheet: "https://www.ti.com/lit/ds/symlink/tps63802.pdf" },
  "TPS63020DSJR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.8, vin_max: 5.5, iout_ma: 3000, iq_ua: 25, datasheet: "https://www.ti.com/lit/ds/symlink/tps63020.pdf" },
  "TPS63001DRCR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.8, vin_max: 5.5, iout_ma: 1200, iq_ua: 50, datasheet: "https://www.ti.com/lit/ds/symlink/tps63001.pdf" },
};

const DK = (mpn: string) => `DigiKey parametrics for ${mpn}`;

/**
 * Loads the Parts Agent picks most often. Supply ranges are DigiKey parametrics (checked 2026-12-09);
 * currents are datasheet typicals or conservative estimates, marked as such in `source`.
 */
export const LOADS: Record<string, LoadFacts> = {
  "ADS1292RIPBSR": { rail: "rail", vmin: 2.7, vmax: 3.6, i_avg_ma: 0.25, i_peak_ma: 0.5, source: `${DK("ADS1292RIPBSR")}: AVDD 2.7-5.25 V, DVDD 1.7-3.6 V, 740 uW` },
  "NRF52832-QFAA-R": { rail: "rail", vmin: 1.7, vmax: 3.6, i_avg_ma: 6, i_peak_ma: 17, source: `${DK("NRF52832-QFAA-R")}: 1.7-3.6 V; current: estimate (CPU + BLE streaming avg, TX +4 dBm LDO-mode peak)` },
  "NRF52840-QIAA-R": { rail: "rail", vmin: 1.7, vmax: 5.5, i_avg_ma: 7, i_peak_ma: 33, source: "nRF52840 product spec: VDDH 2.5-5.5 V / VDD 1.7-3.6 V; current: estimate (TX +8 dBm peak)" },
  "MDBT50Q-1MV2": { rail: "rail", vmin: 1.7, vmax: 5.5, i_avg_ma: 8, i_peak_ma: 32.7, source: `${DK("MDBT50Q-1MV2")}: 1.7-5.5 V, TX 2.7-32.7 mA` },
  "ESP32-S3-WROOM-1-N8R8": { rail: "rail", vmin: 3.0, vmax: 3.6, i_avg_ma: 100, i_peak_ma: 500, source: `${DK("ESP32-S3-WROOM-1-N8R8")}: 3.0-3.6 V, TX 273-330 mA; Espressif datasheet asks for a >= 500 mA supply` },
  "LSM6DSOXTR": { rail: "rail", vmin: 1.71, vmax: 3.6, i_avg_ma: 0.55, i_peak_ma: 0.6, source: "LSM6DSOX datasheet: 1.71-3.6 V, 0.55 mA accel+gyro high-performance" },
  "TPS22918DBVR": { rail: "rail", vmin: 1.0, vmax: 5.5, i_avg_ma: 0.01, i_peak_ma: 0.01, source: `${DK("TPS22918DBVR")}: load 1-5.5 V, Vcc not required` },
  "MAX17048G+T10": { rail: "vbat", vmin: 2.5, vmax: 4.5, i_avg_ma: 0.023, i_peak_ma: 0.04, source: "MAX17048 datasheet: 2.5-4.5 V, 23 uA active (on VBAT)" },
  "LC709203FQH-01TWG": { rail: "vbat", vmin: 2.5, vmax: 5.0, i_avg_ma: 0.015, i_peak_ma: 0.015, source: "LC709203F datasheet: 2.5-5 V, 15 uA operating (on VBAT)" },
  "BQ29700DSER": { rail: "vbat", i_avg_ma: 0.004, i_peak_ma: 0.006, source: "BQ2970 datasheet: ~4 uA (on VBAT)" },
  "MCP73831T-2ACI/OT": { rail: "vbus", vmin: 3.75, vmax: 6.0, source: `${DK("MCP73831T-2ACI/OT")}: VDD max 6 V; datasheet 3.75-6 V (on USB VBUS)` },
  "BQ24074RGTR": { rail: "vbus", vmin: 4.35, vmax: 6.4, source: "BQ24074 datasheet: VIN operating 4.35-6.4 V (on USB VBUS)" },
};

// ---------- helpers ----------

const r2 = (x: number) => Math.round(x * 100) / 100;
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const label = (p: Pick) => `${p.refdes} ${p.mpn}`;

function lookupFacts<T>(table: Record<string, T>, mpn: string): T | undefined {
  if (table[mpn]) return table[mpn];
  const n = norm(mpn);
  const k = Object.keys(table).find((x) => norm(x) === n);
  return k ? table[k] : undefined;
}

/** "1.7V ~ 3.6V" -> [1.7, 3.6]; "6V" -> [undefined, 6]; "Not Required" -> undefined */
export function parseRange(s?: string): [number | undefined, number | undefined] | undefined {
  if (!s || /not required|-$/i.test(s.trim())) return undefined;
  const nums = [...s.matchAll(/(-?\d+(?:\.\d+)?)\s*(m?V)\b/gi)].map((m) => Number(m[1]) / (m[2].toLowerCase() === "mv" ? 1000 : 1));
  if (!nums.length) return undefined;
  return nums.length === 1 ? [undefined, nums[0]] : [Math.min(...nums), Math.max(...nums)];
}

function parseMa(s?: string): number | undefined {
  if (!s) return undefined;
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)\s*(µA|uA|mA|A)\b/g)].map((m) => Number(m[1]) * (m[2] === "A" ? 1000 : m[2] === "mA" ? 1 : 0.001));
  return nums.length ? Math.max(...nums) : undefined;
}

const PASSIVE = /resistor|capacitor|inductor|ferrite|tvs|diode|connector|header|switch|button|crystal|resonator|fet|mosfet|transistor|bjt|fuse|led|antenna|test point/i;

/** Facts for a part we have no curated entry for, from DigiKey parametrics. */
export function factsFromDistributor(d: DistributorPart): LoadFacts & { kind: "ic" | "passive" | "led" | "capacitor" } {
  const p = d.parameters || {};
  const cat = `${d.category ?? ""} ${d.description ?? ""}`;
  const src = `${DK(d.mpn)} (${d.category ?? "?"})`;
  if (/LED/i.test(d.category ?? "") || /\bLED\b/.test(d.description ?? "")) {
    const i = parseMa(p["Current - Test"]) ?? 20;
    return { kind: "led", rail: "rail", i_avg_ma: 1, i_peak_ma: Math.min(i, 5), source: `${src}: indicator, assumed <= 5 mA drive (test ${i} mA)` };
  }
  if (/capacitor/i.test(cat)) {
    const rated = parseRange(p["Voltage - Rated"]);
    return { kind: "capacitor", rail: "none", vmax: rated?.[1], source: `${src}: rated ${p["Voltage - Rated"] ?? "?"}` };
  }
  if (/battery charger/i.test(d.category ?? "")) {
    const r = parseRange(p["Voltage - Supply"] ?? p["Voltage - Supply (Max)"]);
    return { kind: "ic", rail: "vbus", vmin: r?.[0], vmax: r?.[1], source: src };
  }
  if (/battery management/i.test(d.category ?? "")) return { kind: "ic", rail: "vbat", source: src };
  if (PASSIVE.test(d.category ?? "")) return { kind: "passive", rail: "none", source: src };
  const vs = p["Voltage - Supply, Digital"] ?? p["Voltage - Supply"] ?? p["Voltage - Supply (Vcc/Vdd)"] ?? p["Voltage - Load"];
  const r = parseRange(vs);
  const peak = parseMa(p["Current - Transmitting"]) ?? parseMa(p["Current - Supply"]) ?? parseMa(p["Current - Quiescent (Iq)"]);
  return { kind: "ic", rail: "rail", vmin: r?.[0], vmax: r?.[1], i_peak_ma: peak, i_avg_ma: peak !== undefined ? peak / 3 : undefined, source: `${src}: supply ${vs ?? "?"}` };
}

function railVolts(rail: Rail, req: Requirements): [number, number] | undefined {
  if (rail === "rail") return [req.rail_v, req.rail_v];
  if (rail === "vbat") return [req.vin_min_v, req.vin_max_v];
  if (rail === "vbus") return [5.0, 5.0];
  return undefined;
}

const hasUsb = (req: Requirements) => /usb/i.test([req.power_source, ...(req.interfaces ?? []), ...(req.constraints ?? [])].join(" "));

/** "Target runtime of 8 hours or more on a battery of about 300 mAh" -> {hours: 8, mah: 300} */
export function parseBatteryTarget(req: Requirements): { hours?: number; mah?: number; text?: string } {
  const texts = [req.power_source ?? "", ...(req.constraints ?? [])];
  let hours: number | undefined, mah: number | undefined, text: string | undefined;
  for (const t of texts) {
    const m = t.match(/(\d+(?:\.\d+)?)\s*mAh/i);
    const h = t.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b/i);
    if (m && mah === undefined) (mah = Number(m[1])), (text ??= t);
    if (h && hours === undefined && /run|batter|life|operat/i.test(t)) (hours = Number(h[1])), (text = t);
  }
  return { hours, mah, text };
}

// ---------- regulator (same logic as the v2 Code Checks block) ----------

export function checkRegulator(mpn: string, req: Requirements, loadMa: number, rules: CompanyRule[]): RegulatorAttempt {
  const f = lookupFacts(REGULATORS, mpn);
  if (!f) return { mpn, pass: false, failures: [{ rule: "datasheet_facts", expected: "part in facts list", actual: "unknown part", source: "facts" }] };
  const vmin = Number(req.vin_min_v), vmax = Number(req.vin_max_v);
  const fails: RegulatorAttempt["failures"] = [];
  if (f.topology === "LDO") {
    const need = f.dropout_formula === "VR*1.03+VDO" ? f.vout * 1.03 + (f.dropout_v ?? 0) : f.vout + (f.dropout_v ?? 0);
    if (vmin < need) fails.push({ rule: "ldo_dropout", expected: `Vbat_min >= ${r2(need)} V (${f.dropout_formula})`, actual: `Vbat_min ${vmin} V`, source: f.datasheet });
    if (vmax > f.vin_max) fails.push({ rule: "vin_max", expected: `<= ${f.vin_max} V`, actual: `${vmax} V`, source: f.datasheet });
  } else if (!((f.vin_min ?? 0) <= vmin && vmax <= f.vin_max)) {
    fails.push({ rule: "vin_range", expected: `${f.vin_min}-${f.vin_max} V`, actual: `${vmin}-${vmax} V`, source: f.datasheet });
  }
  if (f.vout !== Number(req.rail_v)) fails.push({ rule: "vout", expected: `${req.rail_v} V`, actual: `${f.vout} V`, source: f.datasheet });
  if (loadMa > 0.8 * f.iout_ma) fails.push({ rule: "current_derating", expected: `I_load <= 0.8 x ${f.iout_ma} mA`, actual: `${r2(loadMa)} mA`, source: f.datasheet });
  for (const r of rules) {
    if (r.active === false || r.scope !== "block_type" || r.field !== "topology") continue;
    if (r.op === "neq" && f.topology.toLowerCase() === String(r.value).toLowerCase())
      fails.push({ rule: `rule:${r.rule_id}`, expected: `topology != ${r.value}`, actual: f.topology, source: `company_rules: ${r.reason ?? ""}` });
  }
  return { mpn, topology: f.topology, pass: fails.length === 0, failures: fails };
}

// ---------- board-level checks ----------

export interface BoardResult {
  findings: Finding[];
  unverified: string[];
  budget: { peak_ma: number; avg_ma: number; vbat_ma: number; assumed_ma: number; load_ma: number; parts: string[] };
}

export function checkBoard(req: Requirements, picks: Pick[], distributor: Record<string, DistributorPart | undefined> = {}): BoardResult {
  const findings: Finding[] = [];
  const unverified: string[] = [];
  let peak = 0, avg = 0, vbat = 0;
  const parts: string[] = [];
  const boardMax = Math.max(req.vin_max_v, req.rail_v, hasUsb(req) ? 5 : 0);

  for (const p of picks) {
    if (p.role === "regulator" || lookupFacts(REGULATORS, p.mpn)) continue;
    const qty = Number(p.qty_per_board) || 1;
    const curated = lookupFacts(LOADS, p.mpn);
    const dist = distributor[norm(p.mpn)];
    const f = curated ? { ...curated, kind: "ic" as const } : dist ? factsFromDistributor(dist) : undefined;
    if (!f) {
      unverified.push(`${label(p)}: no datasheet facts and no DigiKey record`);
      continue;
    }

    if (f.kind === "capacitor") {
      if (f.vmax === undefined) unverified.push(`${label(p)}: capacitor rated voltage unknown`);
      else if (f.vmax < 1.5 * req.rail_v)
        findings.push({ rule: "cap_voltage", part: label(p), expected: `rated >= 1.5 x ${req.rail_v} V = ${r2(1.5 * req.rail_v)} V`, actual: `${f.vmax} V`, source: f.source, level: "red" });
      else if (f.vmax < 1.5 * boardMax)
        findings.push({ rule: "cap_voltage", part: label(p), expected: `rated >= 1.5 x ${boardMax} V if placed on the highest rail`, actual: `${f.vmax} V`, source: f.source, level: "yellow" });
      continue;
    }
    if (f.kind === "passive") continue;

    // 1. supply range vs the rail the part sits on
    const rv = railVolts(f.rail, req);
    if (rv && (f.vmin !== undefined || f.vmax !== undefined)) {
      const lo = f.vmin ?? -Infinity, hi = f.vmax ?? Infinity;
      if (rv[0] < lo || rv[1] > hi) {
        const where = f.rail === "rail" ? `${req.rail_v} V rail` : f.rail === "vbat" ? `battery ${req.vin_min_v}-${req.vin_max_v} V` : "USB VBUS 5 V";
        findings.push({ rule: "supply_range", part: label(p), expected: `supply ${f.vmin ?? "?"}-${f.vmax ?? "?"} V covers ${where}`, actual: `${rv[0] === rv[1] ? rv[0] : `${rv[0]}-${rv[1]}`} V`, source: f.source, level: "red" });
      }
    } else if (rv && f.kind === "ic" && f.rail !== "none") unverified.push(`${label(p)}: supply range unknown`);

    // 2. current
    if (f.rail === "rail") {
      if (f.i_peak_ma === undefined) unverified.push(`${label(p)}: supply current unknown (not in budget)`);
      else {
        peak += f.i_peak_ma * qty;
        avg += (f.i_avg_ma ?? f.i_peak_ma) * qty;
        parts.push(`${p.refdes} ${r2(f.i_peak_ma * qty)} mA`);
      }
    } else if (f.rail === "vbat") vbat += (f.i_avg_ma ?? 0) * qty;
  }

  const assumed = Number(req.rail_max_ma) || 0;
  peak = r2(peak);
  if (peak > assumed)
    findings.push({ rule: "power_budget", expected: `requirements rail_max_ma (${assumed} mA) >= summed peak load`, actual: `${peak} mA (${parts.join(", ")})`, source: "sum of per-part peak currents", level: "yellow" });
  return { findings, unverified, budget: { peak_ma: peak, avg_ma: r2(avg), vbat_ma: vbat, assumed_ma: assumed, load_ma: Math.max(peak, assumed), parts } };
}

export function checkBattery(req: Requirements, reg: RegFacts | undefined, budget: BoardResult["budget"]): { finding?: Finding; hours?: number; note: string } {
  const t = parseBatteryTarget(req);
  if (!t.mah || !t.hours) return { note: "no battery capacity + runtime target in requirements; battery life not checked" };
  if (!reg) return { note: "no regulator passed; battery life not checked" };
  const vnom = (req.vin_min_v + req.vin_max_v) / 2;
  const eff = reg.topology === "LDO" ? undefined : 0.85; // switcher efficiency: assumption
  const railBatMa = eff ? (req.rail_v * budget.avg_ma) / eff / vnom : budget.avg_ma; // LDO: Ibat = Iload
  const ibat = railBatMa + reg.iq_ua / 1000 + budget.vbat_ma;
  const hours = r2((t.mah * 0.8) / ibat);
  const note = `${t.mah} mAh x 0.8 / ${r2(ibat)} mA = ${hours} h (target ${t.hours} h${eff ? `, ${eff * 100}% converter efficiency assumed` : ""})`;
  if (hours < t.hours)
    return { hours, note, finding: { rule: "battery_life", expected: `>= ${t.hours} h`, actual: `${hours} h (${r2(ibat)} mA avg from battery)`, source: `requirements: "${t.text}"`, level: "red" } };
  return { hours, note };
}

// ---------- the block ----------

export interface ElectricalInput {
  req: Requirements;
  picks: Pick[];
  candidates: string[]; // ranked regulator MPNs from the Parts / Revise agent
  seed?: string; // case input regulator, tried first
  maxTries?: number;
  rules?: CompanyRule[];
  distributor?: Record<string, DistributorPart | undefined>; // DigiKey records keyed by normalized MPN
  board?: BoardResult; // reuse from the first block (retry block skips the lookups)
}

export function runChecks(input: ElectricalInput) {
  const { req, picks, rules = [] } = input;
  const maxTries = Number(input.maxTries) || 3;
  const seed = String(input.seed ?? "").trim();
  const board = input.board ?? checkBoard(req, picks, input.distributor);

  const cands = (seed ? [seed] : []).concat((input.candidates ?? []).filter((m) => m !== seed)).slice(0, maxTries + (seed ? 1 : 0));
  const attempts: RegulatorAttempt[] = [];
  let chosen: RegulatorAttempt | undefined;
  for (const mpn of cands) {
    const c = checkRegulator(mpn, req, board.budget.load_ma, rules);
    attempts.push(c);
    if (c.pass) {
      chosen = c;
      break;
    }
  }
  const battery = checkBattery(req, chosen && lookupFacts(REGULATORS, chosen.mpn), board.budget);
  const findings = [...board.findings, ...(battery.finding ? [battery.finding] : [])];
  const red = findings.filter((f) => f.level === "red");
  const electricalPass = Boolean(chosen) && red.length === 0;

  const attemptLines = attempts.map(
    (a, i) => `attempt ${i + 1}: ${a.mpn}${a.mpn === seed ? " (from case input)" : ""} ${a.pass ? "PASS" : `FAIL ${a.failures.map((f) => `${f.rule} need ${f.expected}, got ${f.actual}`).join("; ")}`}`,
  );
  const findingLines = findings.map((f) => `${f.level.toUpperCase()} ${f.rule}${f.part ? ` ${f.part}` : ""}: need ${f.expected}, got ${f.actual}`);
  const budgetLine = `rail budget: peak ${board.budget.peak_ma} mA, avg ${board.budget.avg_ma} mA (requirements assumed ${board.budget.assumed_ma} mA; regulator checked at ${board.budget.load_ma} mA)`;
  const lines = [...attemptLines, budgetLine, `battery: ${battery.note}`, ...findingLines, ...(board.unverified.length ? [`unverified: ${board.unverified.join("; ")}`] : [])];

  return {
    // fields the v2 pipeline already reads (Checks Pass, Revise Agent, Build BOM, Log Checks)
    log_status: electricalPass ? "passed" : "failed",
    pass: Boolean(chosen), // regulator loop result: keeps Checks Pass -> Revise Agent semantics unchanged
    chosen_mpn: chosen ? chosen.mpn : null,
    attempts,
    failure_text: lines.join("\n"),
    detail: lines.join(" | "),
    // new
    electrical_pass: electricalPass,
    findings,
    unverified: board.unverified,
    budget: board.budget,
    battery_hours: battery.hours ?? null,
    board,
  };
}
