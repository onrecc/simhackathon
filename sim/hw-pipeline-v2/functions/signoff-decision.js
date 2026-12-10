
const s = $ref.checkpoint2swaps.result;
const h2 = $ref.checkpoint2review && $ref.checkpoint2review.submission;
const h3 = $ref.checkpoint3signoff && $ref.checkpoint3signoff.submission;
const reds = s.lines.filter(l => l.overall === "red");
let status = reds.length === 0 ? "signed_off" : "needs_review";
let verdict = reds.length === 0 ? "auto_approved" : "auto_rejected";
if (h3) { status = h3.approved ? "signed_off" : "rejected"; verdict = h3.approved ? "approved" : "pushed_back"; }
const csv = ["refdes,qty_per_board,mpn,manufacturer,risk"].concat(s.lines.map(l => [l.refdes, l.qty_per_board, l.mpn, '"' + l.manufacturer + '"', l.overall].join(","))).join("\n");
return { finished_at: new Date().toISOString(), status, verdict, red: reds.map(l => ({ mpn: l.mpn, reasons: l.signals.filter(x => x.level === "red").map(x => x.reason) })), summary: s.summary, bom_csv: csv,
  swap_human: h2 ? (h2.approved ? "approved" : "rejected: " + (h2.comments || "")) : null,
  detail: status + ": " + s.summary.red + " red / " + s.summary.yellow + " yellow / " + s.summary.green + " green" + (reds.length ? "; still red: " + reds.map(l => l.mpn).join(", ") : "") };
