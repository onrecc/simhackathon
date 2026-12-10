// Plain-code power budget: Claude only supplied per-part currents; every pass/fail is arithmetic here.
const p = $ref.prepare.result;
const a = $ref.currentprofile || {};
const req = p.req || {};
const railV = p.rail_v;
const VBAT_NOM = 3.7;          // 1S LiPo nominal
const USABLE = 0.8;            // derate: cutoff, aging, temperature
const HEADROOM = 0.25;         // regulator must keep >= 25% output-current headroom
const r2 = (x) => Math.round(x * 100) / 100;

// Battery capacity and runtime target: explicit input wins, then the spec, then Claude's assumption.
const batteryPowered = p.battery_mah_input > 0 || a.battery_powered !== false;
const battery = batteryPowered ? (p.battery_mah_input || Number(a.battery_mah) || 0) : 0;
const batterySrc = p.battery_mah_input ? 'input' : (a.battery_source || 'assumed');
const target = p.runtime_target_h_input || Number(a.runtime_target_h) || 0;
const targetSrc = p.runtime_target_h_input ? 'input' : (a.runtime_source || 'assumed');

// Regulator facts: cached datasheet table first, else Claude's estimate.
const known = p.regulator_known;
const ar = a.regulator || {};
const reg = {
  mpn: p.regulator_mpn,
  topology: (known && known.topology) || ar.topology || 'unknown',
  iout_ma: (known && known.iout_ma) || Number(ar.rated_iout_ma) || Number(ar.iout_ma) || 0,
  iq_ua: known ? known.iq_ua : (Number(ar.iq_ua) || 0),
  package: (known && known.package) || ar.package || 'unknown',
  theta_ja_c_per_w: (known && known.theta_ja_c_per_w) || Number(ar.theta_ja_c_per_w) || 0,
  tj_max_c: (known && known.tj_max_c) || Number(ar.tj_max_c) || 125,
  efficiency: Number(ar.efficiency) > 0.3 && Number(ar.efficiency) <= 1 ? Number(ar.efficiency) : 0.85,
  source: known ? known.source : ('Claude estimate: ' + (ar.source || 'no citation')),
};
const isLdo = /ldo|linear/i.test(reg.topology);

const est = Array.isArray(a.parts) ? a.parts : [];
const rows = [];
let railAvg = 0, railPeak = 0, railSustained = 0, vbatAvg = 0, vbatPeak = 0, sleepFloor = 0;
const warnings = [];
for (const part of p.parts) {
  const e = est.find((x) => x.refdes === part.refdes) || est.find((x) => x.mpn === part.mpn);
  if (!e) { warnings.push({ rule: 'current_estimate_missing', expected: 'estimate for ' + part.refdes, actual: 'none', source: 'Current Profile' }); continue; }
  const duty = Math.min(1, Math.max(0, Number(e.duty) || 0));
  const act = Math.max(0, Number(e.active_ma) || 0);
  const slp = Math.max(0, Number(e.sleep_ua) || 0) / 1000;
  const pk = Math.max(act, Number(e.peak_ma) || 0);
  const avg = (duty * act + (1 - duty) * slp) * part.qty;
  const onVbat = String(e.supply || '').toLowerCase() === 'vbat';
  if (onVbat) { vbatAvg += avg; vbatPeak += pk * part.qty; } else { railAvg += avg; railPeak += pk * part.qty; railSustained += act * part.qty; }
  sleepFloor += slp * part.qty;
  rows.push({ refdes: part.refdes, mpn: part.mpn, qty: part.qty, supply: onVbat ? 'vbat' : 'rail', peak_ma: pk, active_ma: act, sleep_ua: r2(slp * 1000), duty, avg_ma: r2(avg), basis: e.basis || '', confidence: e.confidence || 'low' });
  if ((e.confidence || 'low') === 'low') warnings.push({ rule: 'low_confidence_current', expected: 'datasheet-cited current', actual: part.refdes + ' ' + part.mpn + ' estimated (' + (e.basis || 'no basis') + ')', source: 'Current Profile' });
}

// Battery-side current.
const iq = reg.iq_ua / 1000;
const vinMin = Number(req.vin_min_v) || 0, vinMax = Number(req.vin_max_v) || 0;
const vinNom = batteryPowered ? VBAT_NOM : ((vinMin && vinMax) ? (vinMin + vinMax) / 2 : (vinMax || VBAT_NOM));
const fromRail = isLdo ? railAvg : railAvg * railV / (vinNom * reg.efficiency);
const ibat = fromRail + iq + vbatAvg;
const usable = battery * USABLE;
const runtimeH = ibat > 0 ? usable / ibat : 0;

const failures = [];
// Battery life and rail/regulator current are gated by v2's Code Checks (Rene's electrical checks, always-on currents).
// This workflow only adds a duty-cycle (sleep-aware) runtime ESTIMATE as information, never a failure.
if (!batteryPowered) warnings.push({ rule: 'battery_life_skipped', expected: 'battery-powered product', actual: 'not battery powered (' + (a.battery_basis || 'per spec') + '); runtime estimate skipped', source: 'Current Profile' });
else if (battery && target && runtimeH < target) warnings.push({ rule: 'duty_cycle_runtime_below_target', expected: '>= ' + target + ' h runtime (' + targetSrc + ')', actual: r2(runtimeH) + ' h sleep-aware estimate from ' + battery + ' mAh x ' + USABLE + ' usable at ' + r2(ibat) + ' mA avg', source: 'duty-cycle estimate (informational; v2 Code Checks battery_life is the gate)' });
if (batteryPowered && !target) warnings.push({ rule: 'runtime_target_missing', expected: 'runtime target in spec', actual: 'none; runtime reported only', source: 'spec' });

const limit = reg.iout_ma * (1 - HEADROOM);
const headroomPct = reg.iout_ma ? r2(100 * (1 - railPeak / reg.iout_ma)) : null; // info only; v2 current_derating is the gate
const sleepBat = (isLdo ? sleepFloor : sleepFloor * railV / (VBAT_NOM * reg.efficiency)) + iq;
if (ibat > 0 && sleepBat / ibat > 0.5) warnings.push({ rule: 'sleep_dominated', expected: 'sleep + Iq < 50% of average', actual: r2(100 * sleepBat / ibat) + '% of ' + r2(ibat) + ' mA', source: 'power budget' });
if (batteryPowered && batterySrc !== 'spec' && batterySrc !== 'input') warnings.push({ rule: 'battery_assumed', expected: 'capacity stated in spec', actual: battery + ' mAh assumed', source: a.battery_basis || 'Current Profile' });

// Regulator thermal: Pd at worst-case input and sustained load, Tj = Ta + Pd * thetaJA, keep 20 C below Tj max.
const THERMAL_MARGIN_C = 20;
const ambient = p.ambient_c_input !== null && p.ambient_c_input !== undefined ? p.ambient_c_input : (Number(a.ambient_c) || 40);
const ambientSrc = p.ambient_c_input ? 'input' : (a.ambient_source || 'assumed');
const vinWorst = vinMax || (batteryPowered ? 4.2 : 0);
const iSus = Math.max(railSustained, railAvg) / 1000; // A, every rail part in its active mode
let pd = 0;
if (isLdo) pd = Math.max(0, vinWorst - railV) * iSus + vinWorst * iq / 1000;
else pd = railV * iSus * (1 / reg.efficiency - 1);
const tj = ambient + pd * reg.theta_ja_c_per_w;
const tjLimit = reg.tj_max_c - THERMAL_MARGIN_C;
const thermal = { vin_worst_v: vinWorst, i_sustained_ma: r2(iSus * 1000), pd_mw: r2(pd * 1000), ambient_c: ambient, ambient_source: ambientSrc, theta_ja_c_per_w: reg.theta_ja_c_per_w, package: reg.package, tj_c: r2(tj), tj_limit_c: tjLimit, tj_max_c: reg.tj_max_c,
  formula: isLdo ? 'Pd = (Vin_max - Vout) * I + Vin_max * Iq' : 'Pd = Vout * I * (1/eff - 1)' };
if (!vinWorst) warnings.push({ rule: 'thermal_vin_unknown', expected: 'requirements vin_max_v', actual: 'missing; thermal not checked', source: 'requirements' });
else if (!reg.theta_ja_c_per_w) warnings.push({ rule: 'thermal_theta_unknown', expected: 'thetaJA for ' + reg.mpn, actual: 'unknown; thermal not checked', source: reg.source });
else if (tj > tjLimit) failures.push({ rule: 'thermal', expected: 'Tj <= ' + tjLimit + ' C (' + reg.tj_max_c + ' C max - ' + THERMAL_MARGIN_C + ' C margin)', actual: 'Tj ' + r2(tj) + ' C = ' + ambient + ' C ambient + ' + r2(pd * 1000) + ' mW x ' + reg.theta_ja_c_per_w + ' C/W (' + reg.package + ', ' + (isLdo ? (vinWorst + ' V -> ' + railV + ' V') : 'switcher') + ' at ' + r2(iSus * 1000) + ' mA)', source: reg.source });
if (ambientSrc === 'assumed') warnings.push({ rule: 'ambient_assumed', expected: 'ambient stated in spec', actual: ambient + ' C assumed (' + (a.ambient_basis || '') + ')', source: 'Current Profile' });
if (!known) warnings.push({ rule: 'regulator_facts_estimated', expected: 'cached datasheet facts', actual: reg.mpn + ' facts from Claude: iout ' + reg.iout_ma + ' mA, thetaJA ' + reg.theta_ja_c_per_w + ' C/W, Tj max ' + reg.tj_max_c + ' C', source: reg.source });

const status = failures.length ? 'failed' : (warnings.length ? 'passed_with_warnings' : 'passed');
const detail = status + ': thermal Tj ' + r2(tj) + ' C vs ' + tjLimit + ' C limit (' + r2(pd * 1000) + ' mW on ' + reg.mpn + '); info: ' + (batteryPowered ? ('sleep-aware runtime ' + r2(runtimeH) + ' h vs target ' + (target || 'n/a') + ' h (' + battery + ' mAh ' + batterySrc + ', ' + r2(ibat) + ' mA avg from battery); ') : ('not battery powered, ' + r2(ibat) + ' mA avg input; ')) +
  'rail peak ' + r2(railPeak) + ' mA (' + reg.iout_ma + ' mA max)' +
  (failures.length ? '; FAIL ' + failures.map((f) => f.rule + ' [' + f.actual + ']').join('; ') : '');
return {
  run_id: p.run_id, status, pass: failures.length === 0, detail, failures, warnings,
  runtime_h: r2(runtimeH), runtime_days: r2(runtimeH / 24), runtime_target_h: target, runtime_target_source: targetSrc,
  battery_mah: battery, battery_source: batterySrc, usable_mah: r2(usable),
  avg_battery_ma: r2(ibat), rail_avg_ma: r2(railAvg), rail_peak_ma: r2(railPeak), vbat_side_avg_ma: r2(vbatAvg),
  battery_powered: batteryPowered, thermal,
  regulator: Object.assign({}, reg, { headroom_pct: headroomPct, peak_limit_ma: r2(limit) }),
  parts: rows, skipped: p.skipped,
  method: 'GATE: thermal only (v2 Code Checks already gate battery life, rail budget and regulator current). INFO: peak = sum of per-part worst-case peak_ma on the rail; avg = duty*active + (1-duty)*sleep per part; ' + (isLdo ? 'LDO: Ibat = Irail + Iq' : 'switcher: Iin = Irail*Vrail/(Vin_nom*eff) + Iq') + '; sleep-aware runtime estimate = 0.8*mAh / Ibat; thermal gate: Tj = Ta + Pd*thetaJA <= Tjmax - 20 C at Vin_max and sustained load',
};
