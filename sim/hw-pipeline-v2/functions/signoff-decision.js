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
const designRed = designReds.map(f => ({ mpn: f.part || ("design: " + f.rule + (f.rail ? " [" + f.rail + "]" : "")), rule: f.rule,
  reasons: [f.rule + ": need " + f.expected + ", got " + f.actual + (f.source ? " (" + f.source + ")" : "")] }));
const blocked = reds.length > 0 || designReds.length > 0;
let status = blocked ? "needs_review" : "signed_off";
let verdict = blocked ? "auto_rejected" : "auto_approved";
if (h3) { status = h3.approved ? "signed_off" : "rejected"; verdict = h3.approved ? "approved" : "pushed_back"; }
const csv = ["refdes,qty_per_board,mpn,manufacturer,risk"].concat(s.lines.map(l => [l.refdes, l.qty_per_board, l.mpn, '"' + l.manufacturer + '"', l.overall].join(","))).join("\n");
return { finished_at: new Date().toISOString(), status, verdict,
  red: reds.map(l => ({ mpn: l.mpn, reasons: l.signals.filter(x => x.level === "red").map(x => x.reason) })).concat(designRed),
  design_findings: designReds, electrical_fixes: elecFixes, summary: s.summary, bom_csv: csv,
  swap_human: h2 ? (h2.approved ? "approved" : "rejected: " + (h2.comments || "")) : null,
  detail: status + ": " + s.summary.red + " red / " + s.summary.yellow + " yellow / " + s.summary.green + " green" + (reds.length ? "; still red: " + reds.map(l => l.mpn).join(", ") : "")
    + (elecFixes.length ? "; electrical fixes applied: " + elecFixes.map(a => a.kind + " " + a.target + " " + a.change).join("; ") : "")
    + (designReds.length ? "; design checks failed: " + designReds.map(f => f.rule + " (need " + f.expected + ", got " + f.actual + ")").join("; ") : "") };
