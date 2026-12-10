// Parse inputs, keep parts that draw current, attach known regulator facts.
const s = $ref.start;
function parse(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch (e) { return fallback; }
}
let req = parse(s.requirements, {}) || {};
if (req.obj) req = req.obj;
let lines = parse(s.bom_lines, []);
if (lines && !Array.isArray(lines)) lines = lines.lines || [];
// Cached datasheet facts (same values as v2 PART_FACTS; source: each part's datasheet).
const REG = {
  'MCP1700T-3302E/TT': { topology: 'LDO', iout_ma: 250, iq_ua: 1.6, package: 'SOT-23-3', theta_ja_c_per_w: 336, tj_max_c: 125, source: 'MCP1700 datasheet DS20001826E' },
  'TPS7A2033PDBVR': { topology: 'LDO', iout_ma: 300, iq_ua: 6.5, package: 'SOT-23-5', theta_ja_c_per_w: 232, tj_max_c: 125, source: 'TI TPS7A20 datasheet' },
  'AP2112K-3.3TRG1': { topology: 'LDO', iout_ma: 600, iq_ua: 55, package: 'SOT-23-5', theta_ja_c_per_w: 250, tj_max_c: 125, source: 'Diodes AP2112 datasheet' },
  'TPS63802DLAR': { topology: 'buck-boost', iout_ma: 2000, iq_ua: 11, package: 'VSON-HR-10 2x3', theta_ja_c_per_w: 65, tj_max_c: 125, source: 'TI TPS63802 datasheet' },
  'TPS63020DSJR': { topology: 'buck-boost', iout_ma: 3000, iq_ua: 25, package: 'VSON-14 4x3', theta_ja_c_per_w: 44, tj_max_c: 125, source: 'TI TPS63020 datasheet' },
  'TPS63001DRCR': { topology: 'buck-boost', iout_ma: 1200, iq_ua: 50, package: 'VSON-10 3x3', theta_ja_c_per_w: 48, tj_max_c: 125, source: 'TI TPS63001 datasheet' },
};
const regMpn = String(s.regulator_mpn || '').trim() ||
  ((lines.find((l) => String(l.role || '').toLowerCase() === 'regulator') || {}).mpn || '');
// Passives, connectors, test points, crystals and protection diodes draw ~no current.
const PASSIVE = /^(R|C|L|FB|J|TP|Y|X|D|F|SW|BT|H|MH)[0-9_\-]/i;
const parts = [];
const skipped = [];
for (const l of lines) {
  const refdes = String(l.refdes || '');
  const why = String(l.reason || '') + ' ' + String(l.role || '');
  const isLed = /\bLED\b/i.test(why);
  if (l.mpn === regMpn || String(l.role || '').toLowerCase() === 'regulator') continue;
  if (PASSIVE.test(refdes) && !isLed) { skipped.push(refdes + ' ' + l.mpn); continue; }
  parts.push({ refdes, mpn: l.mpn, manufacturer: l.manufacturer || '', qty: Number(l.qty_per_board) || 1,
    block: l.block_id || '', note: String(l.reason || '').slice(0, 240),
    dk_supply_current: (l.parameters && (l.parameters['Current - Supply'] || l.parameters['Current - Supply (Max)'])) || null });
}
const runId = String(s.run_id || '').trim() || ('PB-' + new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14));
const known = REG[regMpn] || null;
return {
  run_id: runId,
  req,
  rail_v: Number(req.rail_v) || 3.3,
  parts,
  parts_json: JSON.stringify(parts),
  skipped,
  regulator_mpn: regMpn,
  regulator_known: known,
  regulator_json: JSON.stringify({ mpn: regMpn, known_facts: known }),
  battery_mah_input: Number(s.battery_mah) || 0,
  runtime_target_h_input: Number(s.runtime_target_h) || 0,
  ambient_c_input: Number(s.ambient_c) || null,
};
