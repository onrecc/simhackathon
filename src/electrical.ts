// Electrical design checks for the HW Design Pipeline (plain code, no AI). Pure: no I/O.
// Works on a power tree: any number of power inputs (battery of any chemistry/cell count, USB, USB-PD,
// DC jack, 12/24/48 V, PoE, solar...) feeding any number of regulated rails, each rail fed from an input
// or from another rail. Checks:
//   regulator      per rail: input range vs the source feeding it, output voltage (fixed or adjustable range),
//                  LDO dropout, buck needs Vin > Vout, boost needs Vin < Vout, current derating at the rail's
//                  measured load (parts on it + downstream regulators' input current), topology rules
//   supply_range   every IC runs on the rail it sits on (explicit pick.rail, else auto-assigned to a rail
//                  inside its supply range; chargers on the charge input, battery ICs on the battery)
//   power_budget   summed peak load per rail vs the requirements' estimate for that rail
//   battery_life   capacity x 0.8 / average battery current >= target runtime
//   cap_voltage    capacitor rated voltage >= 1.5 x its rail
// Regulator and load facts come from a curated table first, then DigiKey parametrics (any part); anything
// unknown is reported as "unverified", never silently passed.
// Back-compatible with the single-rail v2 pipeline: requirements {vin_min_v, vin_max_v, rail_v, rail_max_ma}
// and a flat regulator candidate list still work, and the legacy output fields keep their meaning.

// ---------- types ----------

export interface PowerInput {
  name: string; // "VBAT", "VBUS", "VIN_24V"
  v_min: number;
  v_max: number;
  kind?: string; // "1S Li-ion", "2xAA", "USB-C 5 V", "USB-PD 20 V", "24 V DC", "PoE 48 V", ...
  battery_mah?: number;
  charge_only?: boolean; // feeds only a charger (e.g. USB charging a battery board)
}

export interface RailSpec {
  name: string; // "3V3", "1V8", "5V"
  v: number;
  max_ma?: number; // requirements' estimate of the rail's peak current
  from?: string; // input or rail name feeding its regulator; default: the first non-charge-only input
}

export interface Requirements {
  power_source?: string;
  vin_min_v: number;
  vin_max_v: number;
  rail_v?: number;
  rail_max_ma?: number;
  inputs?: PowerInput[];
  rails?: RailSpec[];
  battery_mah?: number;
  runtime_h?: number;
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
  rail?: string; // which rail/input the part is powered from
}

export interface Finding {
  rule: string;
  part?: string;
  rail?: string;
  expected: string;
  actual: string;
  source: string;
  level: "red" | "yellow";
}

export interface RegulatorAttempt {
  rail: string;
  mpn: string;
  topology?: string;
  pass: boolean;
  failures: { rule: string; expected: string; actual: string; source: string }[];
}

/** What a DigiKey lookup gives us (PartRecord subset). */
export interface DistributorPart {
  mpn: string;
  manufacturer?: string;
  category?: string;
  description?: string;
  parameters: Record<string, string>;
}

type Topology = "LDO" | "buck" | "boost" | "buck-boost" | "other";

export interface RegFacts {
  manufacturer?: string;
  topology: Topology;
  vout?: number; // fixed output
  vout_min?: number; // adjustable output range
  vout_max?: number;
  dropout_v?: number;
  dropout_formula?: "VR*1.03+VDO" | "VOUT+VDO";
  vin_min?: number;
  vin_max: number;
  iout_ma: number;
  iq_ua?: number;
  datasheet: string;
}

interface LoadFacts {
  rail?: "battery" | "charge"; // fixed placement; otherwise auto-assigned by supply range
  vmin?: number;
  vmax?: number;
  i_avg_ma?: number;
  i_peak_ma?: number;
  source: string;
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

const DKP = (mpn: string) => `DigiKey parametrics for ${mpn} (checked 2026-12-09)`;

/** Regulator catalog. Ranges are DigiKey parametrics; MCP1700 dropout uses its datasheet Note 1 formula. */
export const REGULATORS: Record<string, RegFacts> = {
  // LDOs
  "MCP1700T-3302E/TT": { manufacturer: "Microchip", topology: "LDO", vout: 3.3, dropout_v: 0.35, dropout_formula: "VR*1.03+VDO", vin_max: 6.0, iout_ma: 250, iq_ua: 1.6, datasheet: "https://ww1.microchip.com/downloads/en/DeviceDoc/MCP1700-Low-Quiescent-Current-LDO-20001826E.pdf" },
  "MCP1700T-1802E/TT": { manufacturer: "Microchip", topology: "LDO", vout: 1.8, dropout_v: 0.35, dropout_formula: "VR*1.03+VDO", vin_min: 2.3, vin_max: 6.0, iout_ma: 200, iq_ua: 4, datasheet: DKP("MCP1700T-1802E/TT") },
  "TPS7A2033PDBVR": { manufacturer: "Texas Instruments", topology: "LDO", vout: 3.3, dropout_v: 0.14, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 300, iq_ua: 6.5, datasheet: "https://www.ti.com/lit/ds/symlink/tps7a20.pdf" },
  "TPS7A2018PDBVR": { manufacturer: "Texas Instruments", topology: "LDO", vout: 1.8, dropout_v: 0.2, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 300, iq_ua: 15, datasheet: DKP("TPS7A2018PDBVR") },
  "AP2112K-3.3TRG1": { manufacturer: "Diodes Incorporated", topology: "LDO", vout: 3.3, dropout_v: 0.4, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 600, iq_ua: 55, datasheet: "https://www.diodes.com/assets/Datasheets/AP2112.pdf" },
  "AP2112K-1.8TRG1": { manufacturer: "Diodes Incorporated", topology: "LDO", vout: 1.8, dropout_v: 0.7, dropout_formula: "VOUT+VDO", vin_max: 6.0, iout_ma: 600, iq_ua: 80, datasheet: DKP("AP2112K-1.8TRG1") },
  "LM1117IMPX-5.0/NOPB": { manufacturer: "Texas Instruments", topology: "LDO", vout: 5.0, dropout_v: 1.2, dropout_formula: "VOUT+VDO", vin_max: 15, iout_ma: 800, iq_ua: 5000, datasheet: DKP("LM1117IMPX-5.0/NOPB") },
  "TPS7A1601DGNR": { manufacturer: "Texas Instruments", topology: "LDO", vout_min: 1.2, vout_max: 18.5, dropout_v: 0.5, dropout_formula: "VOUT+VDO", vin_min: 3, vin_max: 60, iout_ma: 100, iq_ua: 15, datasheet: DKP("TPS7A1601DGNR") },
  // bucks
  "TPS62840DLCR": { manufacturer: "Texas Instruments", topology: "buck", vout_min: 1.8, vout_max: 3.3, vin_min: 1.8, vin_max: 6.5, iout_ma: 750, iq_ua: 0.06, datasheet: DKP("TPS62840DLCR") },
  "TPS62933DRLR": { manufacturer: "Texas Instruments", topology: "buck", vout_min: 0.8, vout_max: 22, vin_min: 3.8, vin_max: 30, iout_ma: 3000, datasheet: DKP("TPS62933DRLR") },
  "AP63203WU-7": { manufacturer: "Diodes Incorporated", topology: "buck", vout: 3.3, vin_min: 3.8, vin_max: 32, iout_ma: 2000, datasheet: DKP("AP63203WU-7") },
  "AP63205WU-7": { manufacturer: "Diodes Incorporated", topology: "buck", vout: 5.0, vin_min: 3.8, vin_max: 32, iout_ma: 2000, datasheet: DKP("AP63205WU-7") },
  "LM5164DDAR": { manufacturer: "Texas Instruments", topology: "buck", vout_min: 1.2, vout_max: 100, vin_min: 6, vin_max: 100, iout_ma: 1000, datasheet: DKP("LM5164DDAR") },
  // boosts
  "TPS61023DRLR": { manufacturer: "Texas Instruments", topology: "boost", vout_min: 2.2, vout_max: 5.5, vin_min: 0.5, vin_max: 5.5, iout_ma: 3000, datasheet: DKP("TPS61023DRLR") },
  "TPS61088RHLR": { manufacturer: "Texas Instruments", topology: "boost", vout_min: 4.5, vout_max: 12.6, vin_min: 2.7, vin_max: 12, iout_ma: 10000, datasheet: DKP("TPS61088RHLR") },
  // buck-boosts
  "TPS63802DLAR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout_min: 1.8, vout_max: 5.2, vin_min: 1.3, vin_max: 5.5, iout_ma: 2000, iq_ua: 11, datasheet: "https://www.ti.com/lit/ds/symlink/tps63802.pdf" },
  "TPS63020DSJR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout_min: 1.2, vout_max: 5.5, vin_min: 1.8, vin_max: 5.5, iout_ma: 3000, iq_ua: 25, datasheet: "https://www.ti.com/lit/ds/symlink/tps63020.pdf" },
  "TPS63001DRCR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout: 3.3, vin_min: 1.8, vin_max: 5.5, iout_ma: 1200, iq_ua: 50, datasheet: "https://www.ti.com/lit/ds/symlink/tps63001.pdf" },
  "TPS63070RNMR": { manufacturer: "Texas Instruments", topology: "buck-boost", vout_min: 2.5, vout_max: 9, vin_min: 2, vin_max: 16, iout_ma: 2000, datasheet: DKP("TPS63070RNMR") },
};

/** One-line catalog for agent prompts (they may also propose any other real MPN; it is checked via DigiKey). */
export function catalogText(): string {
  return Object.entries(REGULATORS)
    .map(([m, f]) => `${m} (${f.topology}, in ${f.vin_min ?? "?"}-${f.vin_max} V, out ${f.vout ?? `${f.vout_min}-${f.vout_max}`} V, ${f.iout_ma} mA${f.iq_ua !== undefined ? `, Iq ${f.iq_ua} uA` : ""})`)
    .join("; ");
}

/** Loads the Parts Agent picks most often. Supply ranges: DigiKey parametrics; currents: datasheet typicals or marked estimates. */
export const LOADS: Record<string, LoadFacts> = {
  "ADS1292RIPBSR": { vmin: 2.7, vmax: 3.6, i_avg_ma: 0.25, i_peak_ma: 0.5, source: `${DKP("ADS1292RIPBSR")}: AVDD 2.7-5.25 V, DVDD 1.7-3.6 V, 740 uW` },
  "NRF52832-QFAA-R": { vmin: 1.7, vmax: 3.6, i_avg_ma: 6, i_peak_ma: 17, source: `${DKP("NRF52832-QFAA-R")}: 1.7-3.6 V; current: estimate (BLE streaming avg, TX +4 dBm peak)` },
  "NRF52840-QIAA-R": { vmin: 1.7, vmax: 5.5, i_avg_ma: 7, i_peak_ma: 33, source: "nRF52840 product spec: VDDH 2.5-5.5 V / VDD 1.7-3.6 V; current: estimate" },
  "MDBT50Q-1MV2": { vmin: 1.7, vmax: 5.5, i_avg_ma: 8, i_peak_ma: 32.7, source: `${DKP("MDBT50Q-1MV2")}: 1.7-5.5 V, TX 2.7-32.7 mA` },
  "ESP32-S3-WROOM-1-N8R8": { vmin: 3.0, vmax: 3.6, i_avg_ma: 100, i_peak_ma: 500, source: `${DKP("ESP32-S3-WROOM-1-N8R8")}: 3.0-3.6 V, TX 273-330 mA; Espressif asks for a >= 500 mA supply` },
  "LSM6DSOXTR": { vmin: 1.71, vmax: 3.6, i_avg_ma: 0.55, i_peak_ma: 0.6, source: "LSM6DSOX datasheet: 1.71-3.6 V, 0.55 mA" },
  "TPS22918DBVR": { vmin: 1.0, vmax: 5.5, i_avg_ma: 0.01, i_peak_ma: 0.01, source: `${DKP("TPS22918DBVR")}: load 1-5.5 V` },
  "MAX17048G+T10": { rail: "battery", vmin: 2.5, vmax: 4.5, i_avg_ma: 0.023, i_peak_ma: 0.04, source: "MAX17048 datasheet: 2.5-4.5 V, 23 uA (on the battery)" },
  "LC709203FQH-01TWG": { rail: "battery", vmin: 2.5, vmax: 5.0, i_avg_ma: 0.015, i_peak_ma: 0.015, source: "LC709203F datasheet: 2.5-5 V, 15 uA (on the battery)" },
  "BQ29700DSER": { rail: "battery", i_avg_ma: 0.004, i_peak_ma: 0.006, source: "BQ2970 datasheet: ~4 uA (on the battery)" },
  "MCP73831T-2ACI/OT": { rail: "charge", vmin: 3.75, vmax: 6.0, source: `${DKP("MCP73831T-2ACI/OT")}: VDD max 6 V; datasheet 3.75-6 V` },
  "BQ24074RGTR": { rail: "charge", vmin: 4.35, vmax: 6.4, source: "BQ24074 datasheet: VIN operating 4.35-6.4 V" },
  // 5 V-only interface parts (so a 5 V part planted on a 3.3 V board is caught without a DigiKey lookup)
  "MAX232ECWE+": { vmin: 4.5, vmax: 5.5, i_avg_ma: 8, i_peak_ma: 10, source: "MAX232E datasheet: VCC 4.5-5.5 V, ICC 8 mA typ / 10 mA max (no load)" },
  "MAX232CPE+": { vmin: 4.5, vmax: 5.5, i_avg_ma: 8, i_peak_ma: 10, source: "MAX232 datasheet: VCC 4.5-5.5 V, ICC 8 mA typ / 10 mA max (no load)" },
  "MAX232CSE+": { vmin: 4.5, vmax: 5.5, i_avg_ma: 8, i_peak_ma: 10, source: "MAX232 datasheet: VCC 4.5-5.5 V, ICC 8 mA typ / 10 mA max (no load)" },
  "MAX232IDR": { vmin: 4.5, vmax: 5.5, i_avg_ma: 8, i_peak_ma: 10, source: "TI MAX232 datasheet: VCC 4.5-5.5 V, ICC 8 mA typ / 10 mA max" },
  "MAX232DR": { vmin: 4.5, vmax: 5.5, i_avg_ma: 8, i_peak_ma: 10, source: "TI MAX232 datasheet: VCC 4.5-5.5 V, ICC 8 mA typ / 10 mA max" },
  "MAX485ESA+": { vmin: 4.75, vmax: 5.25, i_avg_ma: 0.5, i_peak_ma: 0.9, source: "MAX485 datasheet: VCC 4.75-5.25 V, ICC 0.3-0.9 mA (no load)" },
  "MAX3232ECAE+": { vmin: 3.0, vmax: 5.5, i_avg_ma: 0.3, i_peak_ma: 1, source: "MAX3232E datasheet: VCC 3.0-5.5 V, ICC 0.3 mA typ / 1 mA max" },
  "MAX3232IDR": { vmin: 3.0, vmax: 5.5, i_avg_ma: 0.3, i_peak_ma: 1, source: "TI MAX3232 datasheet: VCC 3-5.5 V, ICC 0.3 mA typ / 1 mA max" },
};

// ---------- helpers ----------

const r2 = (x: number) => Math.round(x * 100) / 100;
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const label = (p: Pick) => `${p.refdes} ${p.mpn}`;
const SWITCHER_EFF = 0.85; // assumption, stated in every result that uses it

function lookupFacts<T>(table: Record<string, T>, mpn: string): T | undefined {
  if (table[mpn]) return table[mpn];
  const n = norm(mpn);
  const k = Object.keys(table).find((x) => norm(x) === n);
  return k ? table[k] : undefined;
}

/** "1.7V ~ 3.6V" -> [1.7, 3.6]; "6V" -> [undefined, 6]; "Not Required" / "-" -> undefined */
export function parseRange(s?: string): [number | undefined, number | undefined] | undefined {
  if (!s || /not required|^-$/i.test(s.trim())) return undefined;
  const nums = [...s.matchAll(/(-?\d+(?:\.\d+)?)\s*(m?V)\b/gi)].map((m) => Number(m[1]) / (m[2].toLowerCase() === "mv" ? 1000 : 1));
  if (!nums.length) return undefined;
  return nums.length === 1 ? [undefined, nums[0]] : [Math.min(...nums), Math.max(...nums)];
}
const parseV = (s?: string) => parseRange(s)?.[1];

function parseMa(s?: string): number | undefined {
  if (!s) return undefined;
  const nums = [...s.matchAll(/(\d+(?:\.\d+)?)\s*(µA|uA|mA|A)\b/g)].map((m) => Number(m[1]) * (m[2] === "A" ? 1000 : m[2] === "mA" ? 1 : 0.001));
  return nums.length ? Math.max(...nums) : undefined;
}

/** Regulator facts from DigiKey parametrics, for any regulator not in the catalog. */
export function regFromDistributor(d: DistributorPart): RegFacts | undefined {
  const p = d.parameters || {};
  const cat = d.category ?? "";
  if (!/regulator/i.test(cat) && !p["Topology"] && !p["Voltage Dropout (Max)"]) return undefined;
  const t = `${p["Topology"] ?? ""} ${p["Function"] ?? ""} ${cat}`.toLowerCase();
  const topology: Topology = /ldo|linear/.test(t) ? "LDO" : /buck-boost|step-up\/step-down|sepic/.test(t) ? "buck-boost" : /buck|step-down/.test(t) ? "buck" : /boost|step-up/.test(t) ? "boost" : "other";
  const fixed = /fixed/i.test(p["Output Type"] ?? "");
  const outMin = parseV(p["Voltage - Output (Min/Fixed)"]);
  const outMax = parseV(p["Voltage - Output (Max)"]);
  const vinMax = parseV(p["Voltage - Input (Max)"]);
  const iout = parseMa(p["Current - Output"]);
  if (vinMax === undefined || iout === undefined || outMin === undefined) return undefined;
  const dropout = parseV(p["Voltage Dropout (Max)"]);
  const iq = parseMa(p["Current - Quiescent (Iq)"]);
  return {
    manufacturer: d.manufacturer,
    topology,
    ...(fixed || outMax === undefined ? { vout: outMin } : { vout_min: outMin, vout_max: outMax }),
    ...(topology === "LDO" ? { dropout_v: dropout ?? 1.0, dropout_formula: "VOUT+VDO" as const } : {}),
    vin_min: parseV(p["Voltage - Input (Min)"]),
    vin_max: vinMax,
    iout_ma: iout,
    iq_ua: iq !== undefined ? iq * 1000 : undefined,
    datasheet: `${DKP(d.mpn)}${topology === "LDO" && dropout === undefined ? " (no dropout listed; 1.0 V assumed)" : ""}`,
  };
}

const PASSIVE = /resistor|capacitor|inductor|ferrite|tvs|diode|connector|header|switch|button|crystal|resonator|fet|mosfet|transistor|bjt|fuse|antenna|test point/i;

type Kind = "ic" | "passive" | "led" | "capacitor";

/** Facts for a load we have no curated entry for, from DigiKey parametrics. */
export function loadFromDistributor(d: DistributorPart): LoadFacts & { kind: Kind } {
  const p = d.parameters || {};
  const cat = `${d.category ?? ""} ${d.description ?? ""}`;
  const src = `${DKP(d.mpn)} (${d.category ?? "?"})`;
  if (/LED/i.test(d.category ?? "") || /\bLED\b/.test(d.description ?? "")) {
    const i = parseMa(p["Current - Test"]) ?? 20;
    return { kind: "led", i_avg_ma: 1, i_peak_ma: Math.min(i, 5), source: `${src}: indicator, assumed <= 5 mA drive (test ${i} mA)` };
  }
  if (/capacitor/i.test(cat)) return { kind: "capacitor", vmax: parseV(p["Voltage - Rated"]), source: `${src}: rated ${p["Voltage - Rated"] ?? "?"}` };
  if (/battery charger/i.test(d.category ?? "")) {
    const r = parseRange(p["Voltage - Supply"] ?? p["Voltage - Supply (Max)"]);
    return { kind: "ic", rail: "charge", vmin: r?.[0], vmax: r?.[1], source: src };
  }
  if (/battery management/i.test(d.category ?? "")) return { kind: "ic", rail: "battery", source: src };
  if (PASSIVE.test(d.category ?? "")) return { kind: "passive", source: src };
  const vs = p["Voltage - Supply, Digital"] ?? p["Voltage - Supply"] ?? p["Voltage - Supply (Vcc/Vdd)"] ?? p["Voltage - Load"];
  const r = parseRange(vs);
  const peak = parseMa(p["Current - Transmitting"]) ?? parseMa(p["Current - Supply"]) ?? parseMa(p["Current - Quiescent (Iq)"]);
  return { kind: "ic", vmin: r?.[0], vmax: r?.[1], i_peak_ma: peak, i_avg_ma: peak !== undefined ? peak / 3 : undefined, source: `${src}: supply ${vs ?? "?"}` };
}

// ---------- power tree ----------

interface Node {
  name: string;
  isInput: boolean;
  v_min: number;
  v_max: number;
  from?: string;
  max_ma?: number;
  input?: PowerInput;
}

const textOf = (req: Requirements) => [req.power_source, ...(req.interfaces ?? []), ...(req.constraints ?? [])].join(" ");
const isBattery = (i: PowerInput, req: Requirements) => /batt|li-?ion|lipo|li-?po|cell|aa\b|aaa|coin|cr2032|nimh|lifepo/i.test(`${i.kind ?? ""} ${i.name} ${i === normInputs(req)[0] ? req.power_source ?? "" : ""}`);

export function normInputs(req: Requirements): PowerInput[] {
  if (req.inputs?.length) return req.inputs.map((i, n) => ({ ...i, name: i.name || `IN${n + 1}`, v_min: Number(i.v_min), v_max: Number(i.v_max) }));
  const main: PowerInput = { name: "VIN", v_min: Number(req.vin_min_v), v_max: Number(req.vin_max_v), kind: req.power_source, battery_mah: req.battery_mah };
  const out = [main];
  // A battery board that mentions USB charging gets a charge-only VBUS for its charger.
  if (/usb/i.test(textOf(req)) && !(main.v_min <= 5 && 5 <= main.v_max)) out.push({ name: "VBUS", v_min: 4.75, v_max: 5.25, kind: "USB 5 V (charging)", charge_only: true });
  return out;
}

export function normRails(req: Requirements, inputs: PowerInput[]): RailSpec[] {
  const primary = (inputs.find((i) => !i.charge_only) ?? inputs[0]).name;
  if (req.rails?.length) return req.rails.map((r, n) => ({ ...r, name: r.name || `RAIL${n + 1}`, v: Number(r.v), from: r.from || primary }));
  return [{ name: "VDD", v: Number(req.rail_v), max_ma: Number(req.rail_max_ma) || undefined, from: primary }];
}

function buildNodes(req: Requirements) {
  const inputs = normInputs(req);
  const rails = normRails(req, inputs);
  const nodes = new Map<string, Node>();
  for (const i of inputs) nodes.set(i.name, { name: i.name, isInput: true, v_min: i.v_min, v_max: i.v_max, input: i });
  for (const r of rails) nodes.set(r.name, { name: r.name, isInput: false, v_min: r.v, v_max: r.v, from: r.from, max_ma: r.max_ma });
  return { inputs, rails, nodes };
}

/** Rails ordered leaves first (a rail fed from another rail comes before its parent). */
function leavesFirst(rails: RailSpec[]): RailSpec[] {
  const depth = (r: RailSpec, seen = new Set<string>()): number => {
    const parent = rails.find((x) => x.name === r.from);
    if (!parent || seen.has(parent.name)) return 0;
    seen.add(r.name);
    return 1 + depth(parent, seen);
  };
  return [...rails].sort((a, b) => depth(b) - depth(a));
}

// ---------- board-level (loads) ----------

export interface RailLoad {
  peak_ma: number;
  avg_ma: number;
  parts: string[];
  unknown?: string[]; // ICs on this node with no supply-current data: counted as 0 mA in peak/avg
}

export interface BoardResult {
  findings: Finding[];
  unverified: string[];
  loads: Record<string, RailLoad>; // direct loads per node (rails and inputs)
  assignment: Record<string, string>; // refdes -> node name
  // legacy single-rail summary (first rail)
  budget: { peak_ma: number; avg_ma: number; vbat_ma: number; assumed_ma: number; load_ma: number; parts: string[] };
}

export function checkBoard(req: Requirements, picks: Pick[], distributor: Record<string, DistributorPart | undefined> = {}): BoardResult {
  const { inputs, rails, nodes } = buildNodes(req);
  const findings: Finding[] = [];
  const unverified: string[] = [];
  const loads: Record<string, RailLoad> = Object.fromEntries([...nodes.keys()].map((k) => [k, { peak_ma: 0, avg_ma: 0, parts: [] }]));
  const assignment: Record<string, string> = {};
  const battery = inputs.find((i) => isBattery(i, req)) ?? inputs.find((i) => !i.charge_only) ?? inputs[0];
  const charge = inputs.find((i) => i.charge_only) ?? inputs.find((i) => i.v_min <= 5 && 5 <= i.v_max) ?? inputs[0];
  const defaultRail = rails[0];
  const boardMax = Math.max(...[...nodes.values()].map((n) => n.v_max));

  for (const p of picks) {
    if (p.role === "regulator" || lookupFacts(REGULATORS, p.mpn)) continue;
    const qty = Number(p.qty_per_board) || 1;
    const curated = lookupFacts(LOADS, p.mpn);
    const dist = distributor[norm(p.mpn)];
    if (!curated && dist && regFromDistributor(dist)) continue; // a regulator picked as a part
    const f: (LoadFacts & { kind: Kind }) | undefined = curated ? { ...curated, kind: "ic" } : dist ? loadFromDistributor(dist) : undefined;
    if (!f) {
      unverified.push(`${label(p)}: no datasheet facts and no DigiKey record`);
      const n = loads[p.rail ?? ""] ? p.rail! : defaultRail.name;
      (loads[n].unknown ??= []).push(label(p));
      continue;
    }

    // where does it sit?
    let node: Node | undefined = p.rail ? nodes.get(p.rail) : undefined;
    if (p.rail && !node) unverified.push(`${label(p)}: rail "${p.rail}" is not in the power tree (${[...nodes.keys()].join(", ")})`);
    if (!node && f.rail === "battery") node = nodes.get(battery.name);
    if (!node && f.rail === "charge") node = nodes.get(charge.name);
    if (!node && f.kind === "ic" && (f.vmin !== undefined || f.vmax !== undefined)) {
      const fits = rails.filter((r) => (f.vmin ?? -Infinity) <= r.v && r.v <= (f.vmax ?? Infinity));
      node = nodes.get((fits.find((r) => r.name === defaultRail.name) ?? fits[0] ?? defaultRail).name);
    }
    node ??= nodes.get(defaultRail.name)!;
    if (f.kind !== "passive" && f.kind !== "capacitor") assignment[p.refdes] = node.name;

    if (f.kind === "capacitor") {
      const v = p.rail && nodes.get(p.rail) ? nodes.get(p.rail)!.v_max : defaultRail.v;
      if (f.vmax === undefined) unverified.push(`${label(p)}: capacitor rated voltage unknown`);
      else if (f.vmax < 1.5 * v) findings.push({ rule: "cap_voltage", part: label(p), rail: p.rail ?? defaultRail.name, expected: `rated >= 1.5 x ${v} V = ${r2(1.5 * v)} V`, actual: `${f.vmax} V`, source: f.source, level: "red" });
      else if (!p.rail && f.vmax < 1.5 * boardMax) findings.push({ rule: "cap_voltage", part: label(p), expected: `rated >= 1.5 x ${boardMax} V if placed on the highest-voltage node`, actual: `${f.vmax} V`, source: f.source, level: "yellow" });
      continue;
    }
    if (f.kind === "passive") continue;

    // supply range vs that node
    if (f.vmin !== undefined || f.vmax !== undefined) {
      const lo = f.vmin ?? -Infinity, hi = f.vmax ?? Infinity;
      if (node.v_min < lo || node.v_max > hi) {
        const fit = rails.filter((r) => lo <= r.v && r.v <= hi).map((r) => r.name);
        findings.push({
          rule: "supply_range", part: label(p), rail: node.name,
          expected: `supply ${f.vmin ?? "?"}-${f.vmax ?? "?"} V covers ${node.name}${fit.length ? ` (fits rail ${fit.join("/")})` : `; no rail in the tree fits, add a ${r2(((f.vmin ?? 0) + (f.vmax ?? (f.vmin ?? 0) * 1.2)) / 2)} V-class rail`}`,
          actual: `${node.name} ${node.v_min === node.v_max ? node.v_min : `${node.v_min}-${node.v_max}`} V`, source: f.source, level: "red",
        });
      }
    } else if (f.kind === "ic") unverified.push(`${label(p)}: supply range unknown`);

    if (f.i_peak_ma === undefined) {
      if (f.kind === "ic" && f.rail !== "charge") {
        unverified.push(`${label(p)}: supply current unknown (not in budget)`);
        (loads[node.name].unknown ??= []).push(label(p));
      }
    } else {
      const L = loads[node.name];
      L.peak_ma = r2(L.peak_ma + f.i_peak_ma * qty);
      L.avg_ma = r2(L.avg_ma + (f.i_avg_ma ?? f.i_peak_ma) * qty);
      L.parts.push(`${p.refdes} ${r2(f.i_peak_ma * qty)} mA`);
    }
  }

  for (const r of rails) {
    const L = loads[r.name];
    if (r.max_ma !== undefined && L.peak_ma > r.max_ma)
      findings.push({ rule: "power_budget", rail: r.name, expected: `requirements' ${r.name} estimate (${r.max_ma} mA) >= summed peak load`, actual: `${L.peak_ma} mA (${L.parts.join(", ")})`, source: "sum of per-part peak currents", level: "yellow" });
  }
  const first = loads[defaultRail.name];
  const assumed = defaultRail.max_ma ?? 0;
  return {
    findings, unverified, loads, assignment,
    budget: { peak_ma: first.peak_ma, avg_ma: first.avg_ma, vbat_ma: loads[battery.name]?.avg_ma ?? 0, assumed_ma: assumed, load_ma: Math.max(first.peak_ma, assumed), parts: first.parts },
  };
}

// ---------- regulators ----------

export function regFacts(mpn: string, distributor: Record<string, DistributorPart | undefined> = {}): RegFacts | undefined {
  const c = lookupFacts(REGULATORS, mpn);
  if (c) return c;
  const d = distributor[norm(mpn)];
  return d ? regFromDistributor(d) : undefined;
}

export function checkRegulator(mpn: string, rail: { name: string; v: number }, src: { name: string; v_min: number; v_max: number }, loadMa: number, rules: CompanyRule[], distributor: Record<string, DistributorPart | undefined> = {}): RegulatorAttempt {
  const f = regFacts(mpn, distributor);
  const base = { rail: rail.name, mpn };
  if (!f) return { ...base, pass: false, failures: [{ rule: "datasheet_facts", expected: "regulator in catalog or on DigiKey with input/output/current specs", actual: "unknown part", source: "facts + DigiKey" }] };
  const fails: RegulatorAttempt["failures"] = [];
  const v = rail.v, smin = src.v_min, smax = src.v_max;
  const srcTxt = `${src.name} ${smin === smax ? smin : `${smin}-${smax}`} V`;
  // output voltage
  if (f.vout !== undefined) {
    if (Math.abs(f.vout - v) > 0.02 * v) fails.push({ rule: "vout", expected: `${v} V`, actual: `fixed ${f.vout} V`, source: f.datasheet });
  } else if (!((f.vout_min ?? -Infinity) <= v && v <= (f.vout_max ?? Infinity))) fails.push({ rule: "vout", expected: `${v} V`, actual: `adjustable ${f.vout_min}-${f.vout_max} V`, source: f.datasheet });
  // input side
  if (smax > f.vin_max) fails.push({ rule: "vin_max", expected: `source max <= ${f.vin_max} V`, actual: srcTxt, source: f.datasheet });
  if (f.vin_min !== undefined && smin < f.vin_min) fails.push({ rule: "vin_min", expected: `source min >= ${f.vin_min} V`, actual: srcTxt, source: f.datasheet });
  if (f.topology === "LDO") {
    const need = f.dropout_formula === "VR*1.03+VDO" ? v * 1.03 + (f.dropout_v ?? 0) : v + (f.dropout_v ?? 0);
    if (smin < need) fails.push({ rule: "ldo_dropout", expected: `${src.name} min >= ${r2(need)} V (${f.dropout_formula})`, actual: srcTxt, source: f.datasheet });
  } else if (f.topology === "buck") {
    if (smin <= v * 1.05) fails.push({ rule: "buck_headroom", expected: `${src.name} min > ${r2(v * 1.05)} V (buck can only step down; ~95% max duty assumed)`, actual: srcTxt, source: f.datasheet });
  } else if (f.topology === "boost") {
    if (smax >= v) fails.push({ rule: "boost_direction", expected: `${src.name} max < ${v} V (boost can only step up)`, actual: srcTxt, source: f.datasheet });
  }
  if (loadMa > 0.8 * f.iout_ma) fails.push({ rule: "current_derating", expected: `I_load <= 0.8 x ${f.iout_ma} mA`, actual: `${r2(loadMa)} mA`, source: f.datasheet });
  for (const r of rules) {
    if (r.active === false || r.scope !== "block_type" || r.field !== "topology") continue;
    const applies = !(r as any).rail || (r as any).rail === rail.name;
    if (applies && r.op === "neq" && f.topology.toLowerCase() === String(r.value).toLowerCase())
      fails.push({ rule: `rule:${r.rule_id}`, expected: `topology != ${r.value}`, actual: f.topology, source: `company_rules: ${r.reason ?? ""}` });
  }
  return { ...base, topology: f.topology, pass: fails.length === 0, failures: fails };
}

/** Input current a regulator draws from its source for a given output load. */
function inputMa(f: RegFacts | undefined, vout: number, vin: number, outMa: number): number {
  const iq = (f?.iq_ua ?? 0) / 1000;
  if (!f || f.topology === "LDO") return outMa + iq;
  return (vout * outMa) / (SWITCHER_EFF * vin) + iq;
}

// ---------- battery ----------

/** "Target runtime of 8 hours or more on a battery of about 300 mAh" -> {hours: 8, mah: 300} */
export function parseBatteryTarget(req: Requirements): { hours?: number; mah?: number; text?: string } {
  let hours = req.runtime_h, mah = req.battery_mah ?? normInputs(req).find((i) => i.battery_mah)?.battery_mah, text: string | undefined;
  if (hours && mah) return { hours, mah, text: `requirements: ${mah} mAh, ${hours} h` };
  for (const t of [req.power_source ?? "", ...(req.constraints ?? [])]) {
    const m = t.match(/(\d+(?:\.\d+)?)\s*mAh/i);
    const h = t.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hours?)\b/i);
    if (m && mah === undefined) (mah = Number(m[1])), (text ??= t);
    if (h && hours === undefined && /run|batter|life|operat/i.test(t)) (hours = Number(h[1])), (text = t);
  }
  return { hours, mah, text };
}

// ---------- the block ----------

export type Candidates = string[] | Record<string, string[]>;

export interface ElectricalInput {
  req: Requirements;
  picks: Pick[];
  candidates: Candidates; // ranked regulator MPNs: a flat list (first rail) or {rail: [...]}
  seed?: string; // case input regulator, tried first on the first rail
  maxTries?: number;
  rules?: CompanyRule[];
  distributor?: Record<string, DistributorPart | undefined>; // DigiKey records keyed by normalized MPN
  board?: BoardResult; // reuse from the first block (retry block)
  keep?: Record<string, string>; // rail -> regulator already chosen (retry keeps passing rails)
}

export function candidateMap(c: Candidates | undefined, req: Requirements): Record<string, string[]> {
  const rails = normRails(req, normInputs(req));
  if (!c) return {};
  if (Array.isArray(c)) return { [rails[0].name]: c };
  // tolerate [{rail, candidates}] shapes from structured output
  return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, Array.isArray(v) ? v : []]));
}

export function runChecks(input: ElectricalInput) {
  const { req, picks, rules = [] } = input;
  const dist = input.distributor ?? {};
  const maxTries = Number(input.maxTries) || 3;
  const seed = String(input.seed ?? "").trim();
  const board = input.board ?? checkBoard(req, picks, dist);
  const { inputs, rails, nodes } = buildNodes(req);
  const cands = candidateMap(input.candidates, req);

  // load seen by each node = direct loads + downstream regulators' input current (computed leaves first)
  const peak: Record<string, number> = Object.fromEntries(Object.entries(board.loads).map(([k, l]) => [k, l.peak_ma]));
  const avg: Record<string, number> = Object.fromEntries(Object.entries(board.loads).map(([k, l]) => [k, l.avg_ma]));
  const attempts: RegulatorAttempt[] = [];
  const chosen: Record<string, { mpn: string; facts?: RegFacts }> = {};
  const unregulated: string[] = [];

  for (const r of leavesFirst(rails)) {
    const src = nodes.get(r.from!) ?? nodes.get(inputs[0].name)!;
    const load = Math.max(peak[r.name] ?? 0, r.max_ma ?? 0);
    const list = (r.name === rails[0].name && seed ? [seed] : []).concat((cands[r.name] ?? []).filter((m) => m !== seed));
    const tryList = input.keep?.[r.name] ? [input.keep[r.name]] : list.slice(0, maxTries + (r.name === rails[0].name && seed ? 1 : 0));
    if (!tryList.length) unregulated.push(r.name);
    for (const mpn of tryList) {
      const a = checkRegulator(mpn, r, src, load, rules, dist);
      attempts.push(a);
      if (a.pass) {
        chosen[r.name] = { mpn, facts: regFacts(mpn, dist) };
        break;
      }
    }
    // reflect this rail's draw onto its source
    const f = chosen[r.name]?.facts;
    const vin = (src.v_min + src.v_max) / 2;
    peak[src.name] = r2((peak[src.name] ?? 0) + inputMa(f, r.v, src.v_min, load));
    avg[src.name] = r2((avg[src.name] ?? 0) + inputMa(f, r.v, vin, avg[r.name] ?? 0));
  }

  const findings: Finding[] = [...board.findings];
  for (const name of unregulated) findings.push({ rule: "no_regulator", rail: name, expected: `regulator candidates for rail ${name}`, actual: "none proposed", source: "Parts Agent output", level: "red" });

  // battery life on the battery input
  const bat = inputs.find((i) => isBattery(i, req));
  const t = parseBatteryTarget(req);
  let batteryHours: number | null = null;
  let batteryNote = "no battery capacity + runtime target in requirements; battery life not checked";
  if (bat && t.mah && t.hours) {
    const ibat = avg[bat.name] ?? 0;
    batteryHours = ibat > 0 ? r2((t.mah * 0.8) / ibat) : null;
    batteryNote = batteryHours === null ? "no measurable load on the battery" : `${t.mah} mAh x 0.8 / ${r2(ibat)} mA = ${batteryHours} h (target ${t.hours} h; switchers at ${SWITCHER_EFF * 100}% efficiency assumed)`;
    if (batteryHours !== null && batteryHours < t.hours) findings.push({ rule: "battery_life", rail: bat.name, expected: `>= ${t.hours} h`, actual: `${batteryHours} h (${r2(ibat)} mA avg from ${bat.name})`, source: `requirements: "${t.text}"`, level: "red" });
    // Parts powered from the battery (directly or through a regulator) with no current data count as 0 mA,
    // so a pass would be untested: report battery life as unverified (yellow) and name them.
    const fed = new Set([bat.name]);
    for (let grew = true; grew; ) { grew = false; for (const r of rails) if (r.from && fed.has(r.from) && !fed.has(r.name)) { fed.add(r.name); grew = true; } }
    const unknown = [...fed].flatMap((n) => board.loads[n]?.unknown ?? []);
    if (unknown.length) {
      batteryNote += `; UNVERIFIED: no supply current for ${unknown.join(", ")} (counted as 0 mA)`;
      if (!(batteryHours !== null && batteryHours < t.hours))
        findings.push({ rule: "battery_life", rail: bat.name, expected: `supply current known for every part powered from ${bat.name}`, actual: `unknown for ${unknown.join(", ")}; ${batteryHours === null ? "no measurable load" : `${batteryHours} h`} counts them as 0 mA`, source: "datasheet facts / DigiKey", level: "yellow" });
    }
  }

  // input current capability (e.g. USB 500 mA / 900 mA / 3 A, PoE class) when the requirements state it
  for (const i of inputs) {
    const cap = (i as any).max_ma as number | undefined;
    if (cap && (peak[i.name] ?? 0) > cap) findings.push({ rule: "input_current", rail: i.name, expected: `<= ${cap} mA available from ${i.kind ?? i.name}`, actual: `${peak[i.name]} mA peak`, source: "requirements inputs[].max_ma", level: "red" });
  }

  const allChosen = rails.every((r) => chosen[r.name]);
  const red = findings.filter((f) => f.level === "red");
  const electricalPass = allChosen && red.length === 0;
  const first = rails[0].name;

  const tree = rails.map((r) => `${r.from} -> ${r.name} ${r.v} V: ${chosen[r.name]?.mpn ?? "NO REGULATOR PASSED"} (${chosen[r.name]?.facts?.topology ?? "-"}), load ${r2(Math.max(peak[r.name] ?? 0, r.max_ma ?? 0))} mA peak / ${r2(avg[r.name] ?? 0)} mA avg`).join("; ");
  const inputLine = inputs.map((i) => `${i.name} ${i.v_min}-${i.v_max} V${i.kind ? ` (${i.kind})` : ""}: ${r2(peak[i.name] ?? 0)} mA peak`).join("; ");
  const attemptLines = attempts.map((a, i) => `attempt ${i + 1} [${a.rail}]: ${a.mpn}${a.mpn === seed ? " (from case input)" : ""} ${a.pass ? "PASS" : `FAIL ${a.failures.map((f) => `${f.rule} need ${f.expected}, got ${f.actual}`).join("; ")}`}`);
  const findingLines = findings.map((f) => `${f.level.toUpperCase()} ${f.rule}${f.part ? ` ${f.part}` : ""}${f.rail && !f.part ? ` [${f.rail}]` : ""}: need ${f.expected}, got ${f.actual}`);
  const lines = [...attemptLines, `power tree: ${tree}`, `inputs: ${inputLine}`, `battery: ${batteryNote}`, ...findingLines, ...(board.unverified.length ? [`unverified: ${board.unverified.join("; ")}`] : [])];

  const regulators = rails.filter((r) => chosen[r.name]).map((r, i) => ({ refdes: `U_REG${rails.length > 1 ? i + 1 : ""}`, rail: r.name, v: r.v, from: r.from, mpn: chosen[r.name].mpn, manufacturer: chosen[r.name].facts?.manufacturer ?? "", topology: chosen[r.name].facts?.topology }));
  const failedRails = rails.filter((r) => !chosen[r.name]).map((r) => r.name);

  return {
    // fields the v2 pipeline already reads (Checks Pass, Revise Agent, Build BOM, Log Checks)
    log_status: electricalPass ? "passed" : "failed",
    pass: allChosen, // every rail has a regulator that passed: keeps Checks Pass -> Revise Agent semantics
    chosen_mpn: chosen[first]?.mpn ?? null, // first rail (legacy single-rail consumers)
    attempts,
    failure_text: lines.join("\n"),
    detail: lines.join(" | "),
    // new
    electrical_pass: electricalPass,
    regulators, // one BOM line per rail
    failed_rails: failedRails,
    keep: Object.fromEntries(Object.entries(chosen).map(([k, v]) => [k, v.mpn])),
    findings,
    unverified: board.unverified,
    rails: rails.map((r) => ({ ...r, regulator: chosen[r.name]?.mpn ?? null, peak_ma: r2(Math.max(peak[r.name] ?? 0, r.max_ma ?? 0)), avg_ma: r2(avg[r.name] ?? 0) })),
    inputs: inputs.map((i) => ({ ...i, peak_ma: r2(peak[i.name] ?? 0), avg_ma: r2(avg[i.name] ?? 0) })),
    assignment: board.assignment,
    budget: board.budget,
    battery_hours: batteryHours,
    board,
  };
}
