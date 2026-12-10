// Plain-code interface + traceability checks. Claude only supplied cited facts; every pass/fail is decided here.
const p = $ref.prepare.result;
const a = $ref.designfacts || {};
const r2 = (x) => Math.round(x * 100) / 100;
const failures = [];
const warnings = [];
const norm = (x) => String(x || '').toUpperCase().replace(/\s/g, '');
const hex = (x) => { const s = String(x || '').trim().toLowerCase(); const n = s.startsWith('0x') ? parseInt(s, 16) : parseInt(s, 10); return isNaN(n) ? null : '0x' + n.toString(16).toUpperCase().padStart(2, '0'); };

// ---------- Interfaces ----------
const est = Array.isArray(a.parts) ? a.parts : [];
const am = a.mcu || {};
let mcuFacts = p.mcu_line ? p.mcu_line.known : null;
const mcuRef = p.mcu_line ? p.mcu_line.refdes : (am.refdes || '');
const mcu = mcuFacts
  ? { refdes: mcuRef, mpn: p.mcu_line.mpn, i2c: mcuFacts.i2c, spi: mcuFacts.spi, shared: mcuFacts.shared, gpio: mcuFacts.gpio, source: 'cached: ' + mcuFacts.source }
  : { refdes: am.refdes || '', mpn: am.mpn || '', i2c: Number(am.i2c_instances) || 0, spi: Number(am.spi_instances) || 0,
      shared: Number(am.shared_serial_instances) || 0, gpio: Number(am.gpio_available) || 0, source: 'Claude estimate: ' + (am.basis || 'no citation') };
if (!mcu.mpn) failures.push({ rule: 'mcu_missing', expected: 'a host MCU/SoC in the BOM', actual: 'none identified', source: 'BOM' });
else if (!mcuFacts) warnings.push({ rule: 'mcu_facts_estimated', expected: 'cached MCU facts', actual: mcu.mpn + ' uses Claude estimate', source: mcu.source });

const devices = [];
for (const part of p.parts) {
  if (mcu.mpn && (part.refdes === mcu.refdes || norm(part.mpn) === norm(mcu.mpn))) continue;
  const e = est.find((x) => x.refdes === part.refdes) || est.find((x) => norm(x.mpn) === norm(part.mpn)) || {};
  const kb = part.known_bus;
  const bus = String(e.bus_used || 'none').toUpperCase();
  const capable = kb ? kb.buses : (Array.isArray(e.buses_supported) ? e.buses_supported.map((b) => String(b).toUpperCase()) : []);
  if (bus === 'NONE' || bus === 'ANALOG' || bus === 'GPIO') { devices.push({ refdes: part.refdes, mpn: part.mpn, bus: bus.toLowerCase(), source: e.basis || '' }); continue; }
  const opts = (kb && kb.i2c.length ? kb.i2c : (Array.isArray(e.i2c_addresses) ? e.i2c_addresses : [])).map(hex).filter(Boolean);
  const d = { refdes: part.refdes, mpn: part.mpn, bus, capable, i2c_options: bus === 'I2C' ? opts : [], extra_gpio: Math.max(0, Number(e.extra_gpio) || 0),
    source: kb ? 'cached: ' + kb.source : ('Claude: ' + (e.basis || 'no citation')), confidence: kb ? 'high' : (e.confidence || 'low') };
  devices.push(d);
  if (capable.length && !capable.includes(bus)) failures.push({ rule: 'interface_bus', expected: part.refdes + ' ' + part.mpn + ' on a bus it supports (' + capable.join('/') + ')', actual: 'wired as ' + bus, source: d.source });
  if (bus === 'I2C' && !(mcu.i2c > 0)) failures.push({ rule: 'interface_bus', expected: 'MCU ' + mcu.mpn + ' has I2C for ' + part.refdes, actual: 'MCU I2C instances ' + mcu.i2c, source: mcu.source });
  if (bus === 'SPI' && !(mcu.spi > 0)) failures.push({ rule: 'interface_bus', expected: 'MCU ' + mcu.mpn + ' has SPI for ' + part.refdes, actual: 'MCU SPI instances ' + mcu.spi, source: mcu.source });
  if (bus === 'I2C' && !opts.length) warnings.push({ rule: 'i2c_address_unknown', expected: 'I2C address for ' + part.refdes + ' ' + part.mpn, actual: 'unknown', source: d.source });
  if (!kb && d.confidence === 'low') warnings.push({ rule: 'interface_low_confidence', expected: 'datasheet-backed bus facts', actual: part.refdes + ' ' + part.mpn + ' low confidence', source: d.source });
}
// I2C address assignment: backtracking over each device's selectable addresses.
const i2c = devices.filter((d) => d.bus === 'I2C' && d.i2c_options.length);
const assign = {};
function solve(i, used) {
  if (i === i2c.length) return true;
  for (const ad of i2c[i].i2c_options) { if (used.has(ad)) continue; used.add(ad); assign[i2c[i].refdes] = ad; if (solve(i + 1, used)) return true; used.delete(ad); }
  return false;
}
const i2cOk = solve(0, new Set());
if (!i2cOk) {
  const clash = [];
  for (let x = 0; x < i2c.length; x++) for (let y = x + 1; y < i2c.length; y++)
    if (i2c[x].i2c_options.some((o) => i2c[y].i2c_options.includes(o))) clash.push(i2c[x].refdes + ' ' + i2c[x].mpn + ' [' + i2c[x].i2c_options.join('/') + '] vs ' + i2c[y].refdes + ' ' + i2c[y].mpn + ' [' + i2c[y].i2c_options.join('/') + ']');
  failures.push({ rule: 'i2c_address_conflict', expected: 'unique 7-bit address per device on the I2C bus (or a second bus / mux)', actual: clash.join('; ') || 'no assignment possible', source: i2c.map((d) => d.source).join(' | ') });
}
const i2cCount = devices.filter((d) => d.bus === 'I2C').length;
const spiDevs = devices.filter((d) => d.bus === 'SPI');
const uartCount = devices.filter((d) => d.bus === 'UART').length;
if (i2cCount > 0 && p.pullups.length === 0)
  failures.push({ rule: 'i2c_pullups', expected: 'SDA + SCL pull-up resistors in the BOM (e.g. 2 x 4.7 kOhm) for ' + i2cCount + ' I2C device(s)', actual: 'no resistor line mentions pull-up/SDA/SCL/I2C', source: 'BOM lines' });
// Serial instances: one SPI bus serves all SPI devices (one CS each); one I2C bus serves all I2C devices.
const instNeeded = (spiDevs.length ? 1 : 0) + (i2cCount ? 1 : 0);
if (mcu.shared > 0 && instNeeded > mcu.shared)
  failures.push({ rule: 'mcu_peripherals', expected: '<= ' + mcu.shared + ' shared SPI/I2C instances', actual: instNeeded + ' needed', source: mcu.source });
// Pins: SPI SCK/MOSI/MISO + 1 CS per device, I2C SDA/SCL, UART TX/RX each, plus each device's extra control lines (DRDY, INT, RESET, START, EN).
const pins = (spiDevs.length ? 3 + spiDevs.length : 0) + (i2cCount ? 2 : 0) + 2 * uartCount + devices.reduce((n, d) => n + (d.extra_gpio || 0), 0) + Math.max(0, Number(a.other_gpio) || 0);
if (mcu.gpio > 0 && pins > mcu.gpio)
  failures.push({ rule: 'mcu_pins', expected: '<= ' + mcu.gpio + ' GPIO on ' + mcu.mpn, actual: pins + ' needed', source: mcu.source });
// Requirements interfaces list: every named digital bus should be used by something, and every used bus listed.
const reqIf = (Array.isArray(p.req.interfaces) ? p.req.interfaces : []).map((x) => String(x).toUpperCase());
for (const b of ['SPI', 'I2C', 'UART']) {
  const used = devices.some((d) => d.bus === b);
  if (reqIf.some((x) => x.includes(b)) && !used) warnings.push({ rule: 'interface_unused', expected: b + ' device per requirements.interfaces', actual: 'no BOM part on ' + b, source: 'Requirements Agent' });
}
const interfaces = { mcu, devices, i2c_assignment: assign, pullups: p.pullups, spi_cs: spiDevs.map((d) => d.refdes), pins_needed: pins, instances_needed: instNeeded };

// ---------- Requirements traceability ----------
const reqs = Array.isArray(a.requirements) ? a.requirements : [];
const maps = Array.isArray(a.trace) ? a.trace : [];
const matrix = [];
for (const r of reqs) {
  const m = maps.filter((x) => x.req_id === r.id);
  const lo = Number(r.value), hi = r.value_max === null || r.value_max === undefined ? NaN : Number(r.value_max);
  const row = { id: r.id, parameter: r.parameter, requirement: (r.comparator === 'min' ? '>= ' + lo : r.comparator === 'max' ? '<= ' + lo : (r.comparator === 'within' ? 'within ' : '') + lo + ' to ' + hi) + ' ' + (r.unit || ''),
    quote: r.quote, part: '', part_value: '', result: 'unverified', basis: '' };
  if (!m.length) { row.basis = 'no BOM part mapped'; matrix.push(row); warnings.push({ rule: 'trace_unmapped', expected: r.parameter + ' ' + row.requirement, actual: 'no part mapped', source: 'Design Facts' }); continue; }
  // A requirement is met when every mapped part meets it (e.g. both channels' AFE); worst result wins.
  let result = 'pass'; const vals = []; const bases = [];
  for (const x of m) {
    const v = Number(x.part_value), vmax = x.part_value_max === null || x.part_value_max === undefined ? NaN : Number(x.part_value_max);
    let ok;
    if (r.comparator === 'min') ok = (isNaN(vmax) ? v : Math.max(v, vmax)) >= lo;
    else if (r.comparator === 'max') ok = v <= lo;
    else if (r.comparator === 'within') ok = !isNaN(hi) && (v >= lo && (isNaN(vmax) ? v : vmax) <= hi);
    else ok = !isNaN(hi) && !isNaN(vmax) ? (v <= lo && vmax >= hi) : (v >= lo && v <= hi);
    if (isNaN(v)) ok = null;
    vals.push(x.refdes + ' ' + x.mpn + ' ' + (isNaN(vmax) ? v : v + ' to ' + vmax) + ' ' + (x.unit || ''));
    bases.push(x.basis + ' (' + x.confidence + ')');
    // A low-confidence datasheet value never fails the design on its own: it is flagged unverified for a human.
    if (ok === false && x.confidence !== 'low') result = 'fail';
    else if ((ok === null || ok === false || x.confidence === 'low') && result !== 'fail') result = 'unverified';
  }
  row.part = m.map((x) => x.refdes + ' ' + x.mpn).join(', '); row.part_value = vals.join('; '); row.result = result; row.basis = bases.join(' | ');
  matrix.push(row);
  if (result === 'fail') failures.push({ rule: 'traceability', expected: r.parameter + ' ' + row.requirement + ' ("' + String(r.quote || '').slice(0, 120) + '")', actual: row.part_value, source: row.basis });
  if (result === 'unverified') warnings.push({ rule: 'trace_unverified', expected: r.parameter + ' ' + row.requirement, actual: row.part_value || 'n/a', source: row.basis });
}
const tp = matrix.filter((x) => x.result === 'pass').length, tf = matrix.filter((x) => x.result === 'fail').length, tu = matrix.filter((x) => x.result === 'unverified').length;
const ifFails = failures.filter((f) => f.rule !== 'traceability');
const trFails = failures.filter((f) => f.rule === 'traceability');
const status = failures.length ? 'failed' : 'passed';
const ifDetail = (ifFails.length ? 'failed' : 'passed') + ': MCU ' + (mcu.mpn || 'none') + '; ' + spiDevs.length + ' SPI (' + spiDevs.map((d) => d.refdes).join(',') + '), ' + i2cCount + ' I2C ' + JSON.stringify(assign) + ', pull-ups ' + (p.pullups.length || 'none') + ', pins ' + pins + '/' + (mcu.gpio || '?') + (ifFails.length ? '; FAIL ' + ifFails.map((f) => f.rule + ' (' + f.actual + ')').join('; ') : '');
const trDetail = (trFails.length ? 'failed' : 'passed') + ': ' + matrix.length + ' numeric requirements: ' + tp + ' pass, ' + tf + ' fail, ' + tu + ' unverified' + (trFails.length ? '; FAIL ' + trFails.map((f) => f.expected + ' got ' + f.actual).join('; ') : '');
return {
  run_id: p.run_id, status, pass: failures.length === 0,
  interfaces_status: ifFails.length ? 'failed' : 'passed', traceability_status: trFails.length ? 'failed' : 'passed',
  interfaces_detail: ifDetail.slice(0, 1800), traceability_detail: trDetail.slice(0, 1800),
  detail: (status + ' | interfaces ' + ifDetail + ' | traceability ' + trDetail).slice(0, 3000),
  failures, warnings, interfaces, traceability: { pass: tp, fail: tf, unverified: tu, matrix },
};
