// Diff the previous BOM against the edited one, per designator. Plain JS (Sim Function block: no imports).
// Joins each changed part with the DigiKey review of the edited BOM (BOM Review Stage report, "before" = as submitted).
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = String(text || '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x).trim() !== ''));
}
const norm = (h) => String(h).toLowerCase().replace(/[^a-z]/g, '');
const pickCol = (hdr, names) => hdr.findIndex((h) => names.includes(norm(h)));
function byRef(text) {
  const rows = parseCsv(text);
  if (!rows.length) return {};
  const hdr = rows[0];
  const cRef = pickCol(hdr, ['designator', 'designators', 'refdes', 'reference', 'references', 'ref', 'refs']);
  const cMpn = pickCol(hdr, ['mpn', 'partnumber', 'manufacturerpartnumber', 'mfrpn', 'mfrpartnumber', 'pn']);
  const cMfr = pickCol(hdr, ['manufacturer', 'mfr', 'mfg', 'vendor']);
  const cQty = pickCol(hdr, ['qty', 'quantity', 'qtyperboard']);
  const cDesc = pickCol(hdr, ['description', 'desc', 'value', 'comment']);
  const cFp = pickCol(hdr, ['footprint', 'package', 'case']);
  const cDnp = pickCol(hdr, ['dnp', 'donotplace', 'donotpopulate']);
  const out = {};
  rows.slice(1).forEach((r, i) => {
    const get = (c) => (c >= 0 ? String(r[c] ?? '').trim() : '');
    const refs = get(cRef).split(/[\s,;]+/).filter(Boolean);
    const line = { mpn: get(cMpn), manufacturer: get(cMfr), qty: get(cQty), description: get(cDesc), footprint: get(cFp), dnp: get(cDnp), line: i + 2 };
    (refs.length ? refs : ['line' + (i + 2)]).forEach((ref) => { out[ref.toUpperCase()] = line; });
  });
  return out;
}
const oldB = byRef($ref.start.previous_bom_csv);
const newB = byRef($ref.start.bom_csv);
const review = ($ref.bomreviewstage.result && ($ref.bomreviewstage.result.data || $ref.bomreviewstage.result)) || {};
const reportLines = (review.report && review.report.lines) || [];
const reviewFor = (mpn) => {
  const m = String(mpn || '').toUpperCase();
  const l = reportLines.find((x) => x.before && String(x.before.mpn || '').toUpperCase() === m);
  return l ? { overall: l.before.overall, problems: l.before.problems || [], fixedTo: l.after && l.after.mpn !== l.before.mpn ? l.after.mpn : null } : null;
};
const groups = {};
const refs = Array.from(new Set(Object.keys(oldB).concat(Object.keys(newB)))).sort();
for (const ref of refs) {
  const a = oldB[ref]; const b = newB[ref];
  let kind = null;
  if (a && !b) kind = 'removed';
  else if (!a && b) kind = 'added';
  else if (a.mpn.toUpperCase() !== b.mpn.toUpperCase() || (a.mpn === '' && a.description !== b.description)) kind = 'part_changed';
  else if (a.qty !== b.qty || a.dnp !== b.dnp || a.footprint !== b.footprint) kind = 'line_changed';
  if (!kind) continue;
  const key = [kind, a ? a.mpn : '', b ? b.mpn : '', a ? a.footprint : '', b ? b.footprint : ''].join('|');
  if (!groups[key]) groups[key] = { kind, designators: [], before: a || null, after: b || null, review_of_new_part: b ? reviewFor(b.mpn) : null };
  groups[key].designators.push(ref);
}
const changes = Object.values(groups);
return {
  count: changes.length,
  changes,
  unchanged_refs: refs.length - changes.reduce((n, c) => n + c.designators.length, 0),
  prompt: 'A hardware engineer edited a production BOM. Judge EACH change: is it valid?\n' +
    'Check: (1) the new part is a real, correct part for that designator (same function, value/rating, package/footprint, pinout, voltage/current ratings, temperature range) or the change is a deliberate, sensible design change; ' +
    '(2) the DigiKey review of the new part (overall + problems: stock, lifecycle, lead time, company rules) passes; ' +
    '(3) the edit is consistent with the rest of the BOM (quantities match designator counts, nothing required was removed, DNP changes make sense, no duplicate designators).\n' +
    'Use only facts you are confident about; say "unverified" rather than guess.\n' +
    'Reply with JSON only: {"verdict":"valid"|"invalid"|"needs_review","summary":"<one sentence>","changes":[{"designators":["R1"],"from":"<mpn or empty>","to":"<mpn or empty>","verdict":"valid"|"invalid"|"needs_review","reason":"<one or two sentences with the numbers>"}]}\n\n' +
    'Changes (with the DigiKey review of each new part, "overall" is red/yellow/green):\n' + JSON.stringify(changes, null, 1) +
    '\n\nDigiKey review summary of the whole edited BOM: ' + JSON.stringify(review.summary || {}),
};
