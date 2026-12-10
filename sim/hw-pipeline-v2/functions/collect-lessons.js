// Collect Lessons (HW Design Pipeline v2): gathers everything this run can learn from into one list,
// so the Rule Writer agent and the Extract Rules validator see the same evidence ids.
// Sources: code-check failures, auto-rejected swaps, parts still red at sign-off, human comments at
// checkpoints 1-3, and unprocessed rows in the `feedback` table (corrections given after earlier runs).
// Maya's Monday review is turned into rules by Maya Plan / Maya Plan Pack; those pass through Extract Rules as is.
const rid = $ref.initrun.result.run_id;
const rules = ($ref.rulessummary.result.rules || []).filter(r => r.active !== false);
const lessons = [];
const add = (source, kind, text, extra) => lessons.push(Object.assign({ id: "E" + (lessons.length + 1), source, kind, text: String(text).slice(0, 600) }, extra || {}));

// 1. Code checks: every regulator candidate that failed, with the exact numbers.
for (const a of (($ref.buildbom.result || {}).regulator_attempts || [])) {
  if (a.pass) continue;
  for (const f of (a.failures || [])) add("code_checks", "failure", "Regulator " + a.mpn + " (" + (a.topology || "?") + ") failed " + f.rule + ": expected " + f.expected + ", actual " + f.actual + (f.source ? " [" + f.source + "]" : ""), { mpn: a.mpn, topology: a.topology, rule: f.rule });
}

// 2. Checkpoint 1: architecture gate violations and the human verdict (attended runs only).
const gate = $ref.checkpoint1gate.result || {};
for (const v of (gate.violations || [])) add("checkpoint_1", "failure", "Architecture rejected by rule gate: " + v);
const cp1 = $ref.cp1merge.result || {};
if (cp1.comments) add("checkpoint_1", "human", "Reviewer " + (cp1.verdict === "pushed_back" ? "pushed back on" : "approved") + " the architecture: " + cp1.comments);

// 3. Checkpoint 2: swaps that were rejected (auto or human).
const sw = $ref.checkpoint2swaps.result || {};
for (const d of (sw.decisions || [])) if (d.verdict === "auto_rejected" && d.to) add("checkpoint_2", "failure", "Swap " + d.from + " -> " + d.to + " rejected: " + d.reason, { mpn: d.to });
const h2 = $ref.checkpoint2review && $ref.checkpoint2review.submission;
if (h2 && (h2.comments || h2.approved === false)) add("checkpoint_2", "human", "Reviewer " + (h2.approved ? "approved" : "rejected") + " the swaps" + (h2.comments ? ": " + h2.comments : " (no comment)"));

// 4. Sign-off: parts still red (Final Decision = Maya's re-signed result if the run paused for her, else the
//    unattended sign-off), and the human verdict.
const sign = $ref.finaldecision.result || {};
for (const r of (sign.red || [])) add("signoff", "outcome", "Part " + r.mpn + " is still red at sign-off: " + (r.reasons || []).join("; "), { mpn: r.mpn });
const h3 = $ref.checkpoint3signoff && $ref.checkpoint3signoff.submission;
if (h3 && (h3.comments || h3.approved === false)) add("checkpoint_3", "human", "Reviewer " + (h3.approved ? "signed off" : "rejected sign-off") + (h3.comments ? ": " + h3.comments : " (no comment)"));

// 5. Feedback table: human corrections given after earlier (often unattended) runs.
const fbRows = ($ref.loadfeedback.rows || []).filter(r => r && r.data && r.data.processed !== true && String(r.data.comment || "").trim());
for (const r of fbRows) {
  const f = r.data;
  add("feedback", "human", "Reviewer feedback" + (f.run_id ? " on run " + f.run_id : "") + (f.checkpoint ? " (" + f.checkpoint + ")" : "") + (f.verdict ? ", " + f.verdict : "") + (f.mpn ? ", part " + f.mpn : "") + ": " + f.comment, { mpn: f.mpn || undefined, feedback_id: f.feedback_id, row_id: r.id });
}

// Rules Maya Plan already turned from Maya's review into rules this run: shown as active so Claude does not repeat them.
const mayaRules = (($ref.mayaplanpack && $ref.mayaplanpack.result) || {}).rules || [];
const ruleText = rules.concat(mayaRules).map(r => r.rule_id + ": " + r.field + " " + r.op + " " + JSON.stringify(r.value) + (r.reason ? " (" + String(r.reason).slice(0, 120) + ")" : "")).join("\n") || "(none)";
const lessonText = lessons.map(l => l.id + " [" + l.source + ", " + l.kind + "] " + l.text).join("\n") || "(none)";
const prompt = "Run " + rid + ". Turn these lessons into company rules for future runs.\n\nLESSONS:\n" + lessonText + "\n\nRULES ALREADY ACTIVE (do not repeat these):\n" + ruleText;
return {
  run_id: rid, lessons, prompt,
  feedback_rows: fbRows.map(r => ({ id: r.id, feedback_id: r.data.feedback_id })),
  counts: lessons.reduce((m, l) => (m[l.source] = (m[l.source] || 0) + 1, m), {}),
  detail: lessons.length + " lesson(s): " + Object.entries(lessons.reduce((m, l) => (m[l.source] = (m[l.source] || 0) + 1, m), {})).map(([k, v]) => v + " " + k).join(", ") + (fbRows.length ? "; " + fbRows.length + " feedback row(s)" : ""),
};
