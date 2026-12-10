// Parse inputs, split BOM into active parts vs passives, find I2C pull-up evidence, attach cached interface facts.
const s = $ref.start;
function parse(v, fallback) {
  if (v === null || v === undefined || v === '') return fallback;
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch (e) { return fallback; }
}
let req = parse(s.requirements, {}) || {};
if (req.obj) req = req.obj;
let arch = parse(s.architecture, {}) || {};
if (arch.obj) arch = arch.obj;
let lines = parse(s.bom_lines, []);
if (lines && !Array.isArray(lines)) lines = lines.lines || [];
// Cached datasheet facts for parts v2 keeps picking. Keys match as MPN prefixes.
// mcu: i2c/spi = max instances usable as that bus; shared = total SPI+I2C instances when they share hardware (0 = independent).
const MCU = {
  'MDBT50Q': { core: 'nRF52840', i2c: 2, spi: 4, shared: 4, gpio: 48, source: 'nRF52840 PS v1.x: SPIM0-3 / TWIM0-1 share IDs 3-4; MDBT50Q-1MV2 datasheet 48 GPIO' },
  'NRF52840': { core: 'nRF52840', i2c: 2, spi: 4, shared: 4, gpio: 48, source: 'nRF52840 PS v1.x' },
  'NRF52832': { core: 'nRF52832', i2c: 2, spi: 3, shared: 3, gpio: 32, source: 'nRF52832 PS v1.x: SPIM0-2 / TWIM0-1 shared' },
  'NRF52833': { core: 'nRF52833', i2c: 2, spi: 4, shared: 4, gpio: 42, source: 'nRF52833 PS' },
  'ESP32-S3': { core: 'ESP32-S3', i2c: 2, spi: 2, shared: 0, gpio: 36, source: 'ESP32-S3 datasheet (SPI2/SPI3 general purpose; module GPIO count varies)' },
  'ESP32-WROOM': { core: 'ESP32', i2c: 2, spi: 2, shared: 0, gpio: 26, source: 'ESP32-WROOM-32E datasheet (HSPI/VSPI)' },
  'ESP32-C3': { core: 'ESP32-C3', i2c: 1, spi: 1, shared: 0, gpio: 15, source: 'ESP32-C3 datasheet (SPI2 general purpose)' },
};
const DEV = {
  'ADS1292': { buses: ['SPI'], i2c: [], source: 'TI ADS1292R datasheet: SPI-compatible serial interface' },
  'ADS1298': { buses: ['SPI'], i2c: [], source: 'TI ADS1298 datasheet' },
  'ADS1299': { buses: ['SPI'], i2c: [], source: 'TI ADS1299 datasheet' },
  'LSM6DSO': { buses: ['I2C', 'SPI'], i2c: ['0x6A', '0x6B'], source: 'ST LSM6DSO/LSM6DSOX datasheet: SAD 110101x, SA0 selects' },
  'LSM6DS3': { buses: ['I2C', 'SPI'], i2c: ['0x6A', '0x6B'], source: 'ST LSM6DS3 datasheet' },
  'MAX17048': { buses: ['I2C'], i2c: ['0x36'], source: 'Maxim MAX17048 datasheet: fixed slave address 0x36 (7-bit)' },
  'MAX17043': { buses: ['I2C'], i2c: ['0x36'], source: 'Maxim MAX17043 datasheet' },
  'LC709203F': { buses: ['I2C'], i2c: ['0x0B'], source: 'onsemi LC709203F datasheet' },
  'BQ27441': { buses: ['I2C'], i2c: ['0x55'], source: 'TI BQ27441-G1 datasheet' },
  'SHT4': { buses: ['I2C'], i2c: ['0x44'], source: 'Sensirion SHT4x datasheet (A variants 0x44, B 0x45)' },
  'SHT3': { buses: ['I2C'], i2c: ['0x44', '0x45'], source: 'Sensirion SHT3x datasheet: ADDR pin' },
  'BME280': { buses: ['I2C', 'SPI'], i2c: ['0x76', '0x77'], source: 'Bosch BME280 datasheet: SDO selects' },
  'BMP280': { buses: ['I2C', 'SPI'], i2c: ['0x76', '0x77'], source: 'Bosch BMP280 datasheet' },
  'HDC2080': { buses: ['I2C'], i2c: ['0x40', '0x41'], source: 'TI HDC2080 datasheet: ADDR pin' },
  'TMP117': { buses: ['I2C'], i2c: ['0x48', '0x49', '0x4A', '0x4B'], source: 'TI TMP117 datasheet: ADD0 pin' },
  'MAX30102': { buses: ['I2C'], i2c: ['0x57'], source: 'Maxim MAX30102 datasheet' },
  'BMI270': { buses: ['I2C', 'SPI'], i2c: ['0x68', '0x69'], source: 'Bosch BMI270 datasheet' },
  'ICM-42688': { buses: ['I2C', 'SPI'], i2c: ['0x68', '0x69'], source: 'TDK ICM-42688-P datasheet' },
};
const byPrefix = (table, mpn) => {
  const m = String(mpn || '').toUpperCase();
  const k = Object.keys(table).find((k) => m.startsWith(k.toUpperCase()));
  return k ? Object.assign({ key: k }, table[k]) : null;
};
// Passives, connectors, test points, crystals, protection don't sit on a digital bus.
const PASSIVE = /^(R|C|L|FB|J|TP|Y|X|D|F|SW|BT|H|MH|Q)[0-9_\-]/i;
const parts = [];
const passives = [];
const pullups = [];
let mcuLine = null;
for (const l of lines) {
  const refdes = String(l.refdes || '');
  const text = (String(l.role || '') + ' ' + String(l.reason || '') + ' ' + String(l.block_id || '')).toLowerCase();
  if (/^R[0-9_\-]/i.test(refdes) && /pull-?up|\bsda\b|\bscl\b|i2c|i\u00b2c/.test(text)) pullups.push(refdes + ' ' + l.mpn);
  if (String(l.role || '').toLowerCase() === 'regulator') continue;
  if (PASSIVE.test(refdes)) { passives.push(refdes + ' ' + l.mpn); continue; }
  const mcuKnown = byPrefix(MCU, l.mpn);
  const devKnown = byPrefix(DEV, l.mpn);
  if (mcuKnown && !mcuLine) mcuLine = { refdes, mpn: l.mpn, known: mcuKnown };
  parts.push({ refdes, mpn: l.mpn, manufacturer: l.manufacturer || '', block: l.block_id || '',
    note: String(l.reason || '').slice(0, 300), known_mcu: mcuKnown, known_bus: devKnown,
    dk_interface: (l.parameters && (l.parameters['Interface'] || l.parameters['Data Interface'] || l.parameters['Output Type'])) || null });
}
const runId = String(s.run_id || '').trim() || ('IT-' + new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14));
return {
  run_id: runId,
  req,
  req_json: JSON.stringify(req),
  arch_json: JSON.stringify(arch).slice(0, 12000),
  parts,
  parts_json: JSON.stringify(parts),
  passives,
  pullups,
  mcu_line: mcuLine,
  bom_line_count: lines.length,
};
