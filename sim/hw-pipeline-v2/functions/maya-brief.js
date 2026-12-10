// Maya's review brief: the red parts the unattended run could not fix, with what was already tried.
const s = $ref.checkpoint2swaps.result;
const fin = $ref.fixfinalize.result;
const reds = s.lines.filter(l => l.overall === "red");
const tried = {};
for (const l of (fin.report.lines || [])) tried[l.before.mpn] = (l.attempts || []).map(a => (a.chosen ? a.chosen + ": " : "") + (((a.failing || []).join("; ")) || a.reason || "")).filter(Boolean).slice(0, 3);
const parts = reds.map(l => ({ mpn: l.mpn, refdes: l.refdes, qty_per_board: l.qty_per_board, why_red: (l.signals || []).map(x => x.reason).join(" | ").slice(0, 400), bot_tried: tried[l.mpn] || [] }));
const parts_text = parts.map((p, i) => (i + 1) + ". " + p.mpn + " (" + p.refdes + "): " + p.why_red + (p.bot_tried.length ? " | bot already tried: " + p.bot_tried.join(" / ").slice(0, 300) : "")).join("\n");
const dsg = ($ref.signoffdecision.result.design_findings || []).map(f => f.rule + ": need " + f.expected + ", got " + f.actual + (f.part ? " [" + f.part + "]" : ""));
const parts_text2 = parts_text + (dsg.length ? (parts_text ? "\n" : "") + "Design findings (a part swap will not fix these; they stay open after your review): " + dsg.join(" | ") : "");
return { design_findings_text: dsg, parts_text: parts_text2, count: parts.length, parts_json: JSON.stringify(parts),
  detail: parts.length + " red part(s)" + (dsg.length ? " + " + dsg.length + " design finding(s)" : "") + " waiting for Maya: " + parts.map(p => p.mpn + " [" + p.why_red.slice(0, 90) + "]").join("; ") + (dsg.length ? " | design: " + dsg.join("; ").slice(0, 300) : "") };
