const s = $ref.checkpoint2swaps.result;
const h2 = $ref.checkpoint2review && $ref.checkpoint2review.submission;
const h3 = $ref.checkpoint3signoff && $ref.checkpoint3signoff.submission;
const reds = s.lines.filter(l => l.overall === "red");
// Design-level red findings from the electrical code checks (battery_life, rail budget, input current, cap voltage, ...)
// block sign-off too: a BOM where every part is orderable can still miss the spec.
// The electrical result Build BOM used: after the fix loop (Auto Fix / Revise 1 / Revise 2), so only reds
// that survived every fix attempt block sign-off. Falls back to the first Code Checks pass.
const bb = ($ref.buildbom && $ref.buildbom.result) || {};
const cc1 = $ref.codechecks ? $ref.codechecks.result : null;
const designReds = (bb.remaining_red || (cc1 && cc1.findings) || []).filter(f => f && f.level === "red");
const elecFixes = bb.electrical_fixes || [];
// Battery-life backstop: when the spec states a capacity and a runtime ("500 mAh LiPo ... 6-month runtime") but the
// code checks did not verify it (the requirements agent left battery_mah / runtime_h out), check it here from the spec
// text and the electrical budget, so an unverified or missed runtime can't be signed off.
const spec = String(($ref.start && $ref.start.spec_text) || "");
const HOURS = { h: 1, hr: 1, hrs: 1, hour: 1, hours: 1, day: 24, days: 24, week: 168, weeks: 168, month: 730, months: 730, year: 8760, years: 8760, yr: 8760, yrs: 8760 };
const mahM = spec.match(/(\d+(?:\.\d+)?)\s*mAh/i);
const rtM = spec.match(/(\d+(?:\.\d+)?)\s*-?\s*(hours?|hrs?|h|days?|weeks?|months?|years?|yrs?)\s+(?:of\s+)?(?:runtime|run time|run-time|battery life|operation|operating life)/i)
  || spec.match(/(?:runtime|run time|run-time|battery life|lasts?|last for)\s*(?:of|:|for|at least|>=?)?\s*(\d+(?:\.\d+)?)\s*-?\s*(hours?|hrs?|h|days?|weeks?|months?|years?|yrs?)\b/i);
const elecs = [$ref.electricalfix2, $ref.electricalfix1, $ref.electricalautofix].map(x => x && x.result).filter(Boolean).concat(cc1 ? [cc1] : []);
const elec = elecs.find(r => r && (r.budget || r.inputs)) || {};
let batteryCheck = null;
if (mahM && rtM && !designReds.some(f => f.rule === "battery_life") && !(typeof elec.battery_hours === "number")) {
  const mah = Number(mahM[1]), target = Math.round(Number(rtM[1]) * (HOURS[rtM[2].toLowerCase()] || 1));
  const batIn = (elec.inputs || []).find(i => /batt|lipo|li-ion|li-po|cell|coin/i.test((i.kind || "") + " " + (i.name || "")));
  const avg = Number((batIn && batIn.avg_ma) || (elec.budget && (elec.budget.vbat_ma || elec.budget.avg_ma)) || 0);
  const hours = avg > 0 ? Math.round((mah * 0.8 / avg) * 10) / 10 : null;
  batteryCheck = { mah, target_h: target, avg_ma: avg || null, hours, source: 'spec: "' + mahM[0] + '", "' + rtM[0] + '"' };
  if (hours === null) designReds.push({ rule: "battery_life", level: "red", expected: ">= " + target + " h", actual: "not verified (no battery current in the electrical budget)", source: batteryCheck.source });
  else if (hours < target) designReds.push({ rule: "battery_life", level: "red", rail: (batIn && batIn.name) || "battery", expected: ">= " + target + " h", actual: hours + " h (" + mah + " mAh x 0.8 / " + avg + " mA avg)", source: batteryCheck.source });
}
// Suraj's Interface & Traceability Check (child workflow): its failures are design findings too.
const __it = $ref.interfacetraceabilitycheck && $ref.interfacetraceabilitycheck.result; const __itd = __it && (__it.data || __it);
const itFails = ((__itd && __itd.failures) || []).map(f => ({ rule: f.rule, level: "red", expected: f.expected, actual: f.actual, part: f.part || f.refdes || "", source: f.source }));
for (const f of itFails) designReds.push(f);
const designRed = designReds.map(f => ({ mpn: f.part || ("design: " + f.rule + (f.rail ? " [" + f.rail + "]" : "")), rule: f.rule,
  reasons: [f.rule + ": need " + f.expected + ", got " + f.actual + (f.source ? " (" + f.source + ")" : "")] }));
const blocked = reds.length > 0 || designReds.length > 0;
let status = blocked ? "needs_review" : "signed_off";
let verdict = blocked ? "auto_rejected" : "auto_approved";
if (h3) { status = h3.approved ? "signed_off" : "rejected"; verdict = h3.approved ? "approved" : "pushed_back"; }
const csv = ["refdes,qty_per_board,mpn,manufacturer,risk"].concat(s.lines.map(l => [l.refdes, l.qty_per_board, l.mpn, '"' + l.manufacturer + '"', l.overall].join(","))).join("\n");
return { finished_at: new Date().toISOString(), status, verdict,
  red: reds.map(l => ({ mpn: l.mpn, reasons: l.signals.filter(x => x.level === "red").map(x => x.reason) })).concat(designRed),
  design_findings: designReds, battery_check: batteryCheck, electrical_fixes: elecFixes, summary: s.summary, bom_csv: csv,
  swap_human: h2 ? (h2.approved ? "approved" : "rejected: " + (h2.comments || "")) : null,
  detail: status + ": " + s.summary.red + " red / " + s.summary.yellow + " yellow / " + s.summary.green + " green" + (reds.length ? "; still red: " + reds.map(l => l.mpn).join(", ") : "")
    + (elecFixes.length ? "; electrical fixes applied: " + elecFixes.map(a => a.kind + " " + a.target + " " + a.change).join("; ") : "")
    + (designReds.length ? "; design checks failed: " + designReds.map(f => f.rule + " (need " + f.expected + ", got " + f.actual + ")").join("; ") : "") };
