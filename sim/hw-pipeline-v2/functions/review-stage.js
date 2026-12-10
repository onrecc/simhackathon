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

const rules = $ref.rulessummary.result.rules || [];
const b = $ref.buildbom.result;
const out = [];
for (const l of b.lines) { const req = l.qty_per_board * b.build_qty; const p = await dkLookup(l.mpn, req); const sc = scorePart(p, req, rules);
  out.push(Object.assign({}, l, { required: req, part: p, overall: sc.overall, signals: sc.signals })); }
const sum = { red: 0, yellow: 0, green: 0 }; for (const o of out) sum[o.overall]++;
const live = out.filter(o => o.part.source === "digikey-live").length;
return { log_status: sum.red ? "failed" : "passed", lines: out, summary: sum, live_lookups: live,
  detail: sum.red + " red / " + sum.yellow + " yellow / " + sum.green + " green (" + live + "/" + out.length + " live DigiKey lookups). Red: " + out.filter(o => o.overall === "red").map(o => o.mpn + " [" + o.signals.filter(s => s.level === "red").map(s => s.reason).join("; ") + "]").join(", ") };
