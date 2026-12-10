// After Maya's feedback + the hint fix pass: rebuild the BOM lines, re-score, and make the final sign-off decision.
const nm = x => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const s = $ref.checkpoint2swaps.result, pk = $ref.mayaplanpack.result;
const found = []; (function walk(x, d) { if (!x || typeof x !== "object" || d > 6) return; if (x.kind === "recheck" && x.before) { found.push(x); return; } for (const v of (Array.isArray(x) ? x : Object.values(x))) walk(v, d + 1); })($ref.eachhint.results, 0);
let lines = s.lines.map(l => Object.assign({}, l));
const changes = [];
lines = lines.filter(l => { const d = pk.dropped.find(x => nm(x.mpn) === nm(l.mpn)); if (d) { changes.push("dropped " + l.mpn + " (" + d.reason + ")"); return false; } return true; });
for (const l of lines) {
  const a = pk.accepted.find(x => nm(x.mpn) === nm(l.mpn));
  if (a && l.overall === "red") { l.overall = "yellow"; l.status = "accepted_by_maya"; l.signals = []; changes.push("accepted " + l.mpn + " as-is (" + a.reason + ")"); continue; }
  const f = found.find(x => x.status === "fixed" && nm(x.before.mpn) === nm(l.mpn));
  if (f && l.overall === "red") { changes.push(l.mpn + " -> " + f.after.mpn + " (" + f.after.overall + ", stock " + f.after.stock + ") with Maya's hint"); l.was = l.mpn; l.mpn = f.after.mpn; l.manufacturer = f.after.manufacturer || l.manufacturer; l.overall = f.after.overall; l.status = "fixed_with_maya_hint"; l.signals = []; }
}
const sum = { red: 0, yellow: 0, green: 0 }; for (const l of lines) if (sum[l.overall] !== undefined) sum[l.overall]++;
const reds = lines.filter(l => l.overall === "red");
const dsgOpen = ($ref.signoffdecision.result.design_findings || []);
const status = (reds.length === 0 && dsgOpen.length === 0) ? "signed_off" : "needs_review";
const csv = ["refdes,qty_per_board,mpn,manufacturer,risk"].concat(lines.map(l => [l.refdes, l.qty_per_board, l.mpn, '"' + l.manufacturer + '"', l.overall].join(","))).join("\n");
return { finished_at: new Date().toISOString(), status, verdict: "maya_reviewed", red: reds.map(l => ({ mpn: l.mpn, reasons: (l.signals || []).map(x => x.reason) })).concat(dsgOpen.map(f => ({ mpn: "design: " + f.rule, reasons: [f.rule + ": need " + f.expected + ", got " + f.actual] }))), summary: sum, bom_csv: csv, lines, changes, red_before: s.summary.red, red_after: reds.length,
  detail: status + " after Maya's review: " + reds.length + " red / " + sum.yellow + " yellow / " + sum.green + " green (red " + s.summary.red + " -> " + reds.length + "). " + (changes.join("; ") || "no changes") + (reds.length ? "; still red: " + reds.map(l => l.mpn).join(", ") : "") + (dsgOpen.length ? "; design findings still open: " + dsgOpen.map(f => f.rule).join(", ") : "") };
