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
const DK_HOST = "https://api.digikey.com";
let __tok = null;
async function dkToken() {
  if (__tok) return __tok;
  const res = await fetch(DK_HOST + "/v1/oauth2/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "client_id=" + encodeURIComponent($env.DIGIKEY_CLIENT_ID) + "&client_secret=" + encodeURIComponent($env.DIGIKEY_CLIENT_SECRET) + "&grant_type=client_credentials" });
  if (!res.ok) throw new Error("DigiKey token " + res.status);
  __tok = (await res.json()).access_token; return __tok;
}
function toLifecycle(s, p) { s = String(s || "").toLowerCase();
  if (s.includes("obsolete")) return "obsolete"; if (s.includes("last time")) return "last_time_buy";
  if (s.includes("not for new") || s.includes("nrnd")) return "nrnd"; if (s.includes("discontinued") || (p && p.Discontinued)) return "discontinued";
  if (s.includes("active")) return "active"; return "unknown"; }
async function dkLookup(mpn, qty) {
  try {
    const t = await dkToken();
    const res = await fetch(DK_HOST + "/products/v4/search/" + encodeURIComponent(mpn) + "/productdetails", { headers: {
      Authorization: "Bearer " + t, "X-DIGIKEY-Client-Id": $env.DIGIKEY_CLIENT_ID, "X-DIGIKEY-Locale-Site": "US", "X-DIGIKEY-Locale-Language": "en", "X-DIGIKEY-Locale-Currency": "USD", Accept: "application/json" } });
    if (res.status === 404) return { mpn, notFound: true, source: "digikey-live" };
    if (!res.ok) throw new Error("DigiKey " + res.status);
    const p = (await res.json()).Product || {};
    const all = p.ProductVariations || []; const vars = all.some(v => !v.MarketPlace) ? all.filter(v => !v.MarketPlace) : all;
    const v = vars.slice().sort((a, b) => (((a.QuantityAvailableforPackageType || 0) >= qty ? 0 : 1) - ((b.QuantityAvailableforPackageType || 0) >= qty ? 0 : 1)) || ((a.MinimumOrderQuantity || 1e9) - (b.MinimumOrderQuantity || 1e9)))[0] || {};
    const br = (v.StandardPricing || []).map(b => ({ q: Number(b.BreakQuantity), u: Number(b.UnitPrice) })).sort((a, b) => a.q - b.q);
    let price; for (const b of br) if (b.q <= qty) price = b.u; if (price === undefined && br.length) price = br[0].u;
    if (price === undefined && Number(p.UnitPrice) > 0) price = Number(p.UnitPrice);
    const exact = String(p.ManufacturerProductNumber || "").replace(/[^a-z0-9]/gi, "").toLowerCase() === String(mpn).replace(/[^a-z0-9]/gi, "").toLowerCase();
    return { mpn: p.ManufacturerProductNumber || mpn, exact, manufacturer: (p.Manufacturer || {}).Name || "", lifecycle: toLifecycle((p.ProductStatus || {}).Status, p), lifecycleRaw: (p.ProductStatus || {}).Status,
      stock: Number(p.QuantityAvailable != null ? p.QuantityAvailable : Math.max(0, ...vars.map(x => Number(x.QuantityAvailableforPackageType || 0)))),
      leadWeeks: p.ManufacturerLeadWeeks != null ? Number(p.ManufacturerLeadWeeks) : undefined, unitPrice: price, moq: v.MinimumOrderQuantity,
      normallyStocking: p.NormallyStocking, rohs: (p.Classifications || {}).RohsStatus, productUrl: p.ProductUrl, source: "digikey-live" };
  } catch (e) {
    if (DK_CACHE[mpn]) return Object.assign({ exact: true, lookupError: String(e.message || e) }, DK_CACHE[mpn]);
    return { mpn, lookupError: String(e.message || e), source: "none" };
  }
}
// Port of src/score.ts (Rene): red / yellow / green per line + company rules.
const RANK = { green: 0, yellow: 1, red: 2 };
function worst(ls) { return ls.reduce((a, b) => RANK[b] > RANK[a] ? b : a, "green"); }
function ruleHolds(r, p) { const a = p[r.field]; if (a === undefined || a === null) return true; const n = x => typeof x === "number" ? x : Number(x); const val = r.value;
  switch (r.op) { case "gte": return a !== undefined && n(a) >= n(val); case "lte": return a !== undefined && n(a) <= n(val);
    case "eq": return String(a).toLowerCase() === String(val).toLowerCase(); case "neq": return String(a).toLowerCase() !== String(val).toLowerCase();
    case "in": return Array.isArray(val) && val.map(x => String(x).toLowerCase()).includes(String(a).toLowerCase());
    case "not_in": return Array.isArray(val) && !val.map(x => String(x).toLowerCase()).includes(String(a).toLowerCase()); default: return true; } }
function scorePart(p, required, rules) {
  const s = [];
  if (p.notFound || p.source === "none") { s.push({ signal: "data_quality", level: "red", reason: p.notFound ? "MPN not found on DigiKey" : "lookup failed: " + p.lookupError }); return { overall: "red", signals: s }; }
  s.push(p.exact === false ? { signal: "data_quality", level: "yellow", reason: "closest match " + p.mpn } : { signal: "data_quality", level: "green", reason: "exact MPN match" + (p.source === "cache" ? " (cached snapshot)" : "") });
  const lc = p.lifecycle; s.push(["obsolete", "last_time_buy", "discontinued"].includes(lc) ? { signal: "lifecycle", level: "red", reason: p.lifecycleRaw } : lc === "nrnd" ? { signal: "lifecycle", level: "yellow", reason: "NRND" } : lc === "active" ? { signal: "lifecycle", level: "green", reason: "Active" } : { signal: "lifecycle", level: "yellow", reason: "lifecycle " + (p.lifecycleRaw || "unknown") });
  if (p.stock < required) { s.push({ signal: "stock", level: "red", reason: "stock " + p.stock + " < required " + required });
    if (p.leadWeeks === undefined) s.push({ signal: "lead_time", level: "yellow", reason: "short on stock, lead time unknown" });
    else if (p.leadWeeks > 16) s.push({ signal: "lead_time", level: "red", reason: "lead " + p.leadWeeks + " w > 16 w" });
    else if (p.leadWeeks >= 8) s.push({ signal: "lead_time", level: "yellow", reason: "lead " + p.leadWeeks + " w" });
  } else if (p.stock < 3 * required) s.push({ signal: "stock", level: "yellow", reason: "stock " + p.stock + " < 3x required " + required });
  else s.push({ signal: "stock", level: "green", reason: "stock " + p.stock + " >= 3x required " + required });
  if (p.unitPrice === undefined && p.source !== "cache") s.push({ signal: "orderable", level: "red", reason: "no DigiKey price" });
  if (p.moq && p.moq > required) s.push({ signal: "orderable", level: "yellow", reason: "MOQ " + p.moq + " > required " + required });
  if (p.normallyStocking === false) s.push({ signal: "stocking", level: "yellow", reason: "not normally stocked" });
  const r = String(p.rohs || "").toLowerCase(); s.push(!r ? { signal: "compliance", level: "yellow", reason: "RoHS unknown" } : (r.includes("non") || r.includes("not compliant")) ? { signal: "compliance", level: "red", reason: p.rohs } : { signal: "compliance", level: "green", reason: p.rohs });
  for (const ru of rules || []) { if (ru.active === false) continue; if (ru.scope === "block_type") continue; if (!ruleHolds(ru, p)) s.push({ signal: "rule:" + ru.rule_id, level: ru.level || "red", reason: "company rule " + ru.field + " " + ru.op + " " + JSON.stringify(ru.value) + " (" + ru.reason + ")" }); }
  return { overall: worst(s.map(x => x.level)), signals: s };
}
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

const rules = $ref.rulessummary.result.rules || [];
const req = $ref.requirementsagent;
const rv = $ref.reviewstage.result;
const decisions = []; const lines = rv.lines.map(l => Object.assign({}, l));
for (const l of lines) {
  if (l.overall !== "red") continue;
  if (l.role !== "regulator") { decisions.push({ refdes: l.refdes, from: l.mpn, to: null, verdict: "auto_rejected", reason: "no form-fit-function alternate generator for this class yet: left for human review" }); continue; }
  let done = false;
  for (const alt of Object.keys(PART_FACTS)) {
    if (alt === l.mpn) continue;
    const ck = checkRegulator(alt, req, rules);
    if (!ck.pass) continue;
    const p = await dkLookup(alt, l.required); const sc = scorePart(p, l.required, rules);
    if (sc.overall === "red") { decisions.push({ refdes: l.refdes, from: l.mpn, to: alt, verdict: "auto_rejected", reason: sc.signals.filter(s => s.level === "red").map(s => s.signal + ": " + s.reason).join("; "), signals: sc.signals }); continue; }
    decisions.push({ refdes: l.refdes, from: l.mpn, to: alt, verdict: "auto_approved", reason: "passes code checks; review " + sc.overall + " (" + sc.signals.filter(s => s.level !== "green").map(s => s.reason).join("; ") + ")" });
    Object.assign(l, { mpn: alt, manufacturer: PART_FACTS[alt].manufacturer, part: p, overall: sc.overall, signals: sc.signals, swapped_from: decisions[decisions.length - 1].from });
    done = true; break;
  }
  if (!done) decisions.push({ refdes: l.refdes, from: l.mpn, to: null, verdict: "auto_rejected", reason: "no alternate passed both code checks and review" });
}
const sum = { red: 0, yellow: 0, green: 0 }; for (const o of lines) sum[o.overall]++;
const acc = decisions.filter(d => d.verdict === "auto_approved").length;
return { decisions, lines, summary: sum, status: decisions.some(d => d.verdict === "auto_rejected") ? "auto_rejected" : "auto_approved",
  detail: decisions.length ? decisions.map(d => d.verdict + ": " + d.from + " -> " + (d.to || "none") + " (" + d.reason + ")").join(" | ") : "no red lines: nothing to swap" };
