// Checkpoint 2 (unattended): accept a swap only if its fresh re-lookup re-scored with no red signal.
const fin = $ref.fixfinalize.result;
const lines = fin.report.lines.map(l => {
  const after = l.after; const overall = after ? after.overall : l.before.overall;
  return { refdes: (l.designators || []).join(" "), qty_per_board: Math.round(l.requiredQty / (Number($ref.start.build_qty) || 10)) || 1,
    mpn: after ? after.mpn : l.before.mpn, manufacturer: after ? after.manufacturer : l.before.manufacturer, overall,
    status: l.status, was: l.before.mpn,
    signals: overall === "red" ? l.before.problems.filter(p => true).map(p => ({ level: "red", reason: p })) : [] };
});
const decisions = [];
for (const l of fin.report.lines) {
  if (l.status === "fixed") decisions.push({ refdes: (l.designators || []).join(" "), from: l.before.mpn, to: l.after.mpn, verdict: l.after.overall !== "red" ? "auto_approved" : "auto_rejected", reason: "re-scored " + l.after.overall + " on fresh DigiKey lookup: " + ((l.attempts[l.attempts.length - 1] || {}).reason || "") });
  else if (l.status === "needs_review") for (const a of (l.attempts || [])) if (a.chosen) decisions.push({ refdes: (l.designators || []).join(" "), from: l.before.mpn, to: a.chosen, verdict: "auto_rejected", reason: "re-check failed: " + (a.failing || []).join("; ") });
}
const sum = { red: 0, yellow: 0, green: 0 }; for (const o of lines) if (sum[o.overall] !== undefined) sum[o.overall]++;
const acc = decisions.filter(d => d.verdict === "auto_approved").length, rej = decisions.length - acc;
return { decisions, lines, summary: sum, status: rej ? "auto_rejected" : "auto_approved",
  detail: acc + " swap(s) auto-accepted (no red on re-score), " + rej + " rejected; " + fin.detail };
