// Checkpoint 2 (unattended): accept a swap only if its fresh re-lookup re-scored with no red signal.
const fin = $ref.fixfinalize.result;
const __blk = x => /^lead_time:.*>|^lifecycle:|stock: stock \d+ < required|MPN not found|no DigiKey price|^rule:(?!.*stock gte)/i.test(String(x));
const __nm = x => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const __w = new Set($ref.rulessummary.result.waived_mpns || []);
const lines = fin.report.lines.map(l => {
  const after = l.after; let overall = after ? after.overall : l.before.overall;
  const waived = !after && l.status === "needs_review" && __w.has(__nm(l.before.mpn)) && (l.before.problems || []).some(x => /^rule:/i.test(String(x))) && !(l.before.problems || []).some(__blk); if (waived) overall = "yellow";
  return { refdes: (l.designators || []).join(" "), qty_per_board: Math.round(l.requiredQty / (Number($ref.start.build_qty) || 10)) || 1,
    mpn: after ? after.mpn : l.before.mpn, manufacturer: after ? after.manufacturer : l.before.manufacturer, overall,
    status: waived ? "waived" : l.status, was: l.before.mpn,
    signals: overall === "red" ? l.before.problems.filter(p => true).map(p => ({ level: "red", reason: p })) : [] };
});
// Thermal gate (Power Budget Check): a failed regulator thermal check makes the regulator line red, a warning-only result leaves it as is.
const __th = $ref.thermalresult && $ref.thermalresult.result;
if (__th && __th.fail) for (const l of lines) if (String(l.mpn).toUpperCase() === String(__th.regulator).toUpperCase() && l.overall !== "red") { l.overall = "red"; l.signals = (l.signals || []).concat([{ level: "red", reason: "thermal: " + __th.detail }]); }
const decisions = [];
for (const l of fin.report.lines) {
  if (l.status === "fixed") decisions.push({ refdes: (l.designators || []).join(" "), from: l.before.mpn, to: l.after.mpn, verdict: l.after.overall !== "red" ? "auto_approved" : "auto_rejected", reason: "re-scored " + l.after.overall + " on fresh DigiKey lookup: " + ((l.attempts[l.attempts.length - 1] || {}).reason || "") });
  else if (l.status === "needs_review" && !(__w.has(__nm(l.before.mpn)) && (l.before.problems || []).some(x => /^rule:/i.test(String(x))) && !(l.before.problems || []).some(__blk))) for (const a of (l.attempts || [])) if (a.chosen) decisions.push({ refdes: (l.designators || []).join(" "), from: l.before.mpn, to: a.chosen, verdict: "auto_rejected", reason: "re-check failed: " + (a.failing || []).join("; ") });
}
const sum = { red: 0, yellow: 0, green: 0 }; for (const o of lines) if (sum[o.overall] !== undefined) sum[o.overall]++;
const acc = decisions.filter(d => d.verdict === "auto_approved").length, rej = decisions.length - acc;
return { decisions, lines, summary: sum, status: rej ? "auto_rejected" : "auto_approved",
  detail: acc + " swap(s) auto-accepted (no red on re-score), " + rej + " rejected; " + fin.detail };
