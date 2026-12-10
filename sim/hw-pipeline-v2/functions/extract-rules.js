
const existing = new Set(($ref.rulessummary.result.rules || []).map(r => r.rule_id));
const req = $ref.requirementsagent; const out = []; const now = new Date().toISOString(); const rid = $ref.initrun.result.run_id;
const att = $ref.buildbom.result.regulator_attempts || [];
const ldoFail = att.find(a => a.topology === "LDO" && a.failures.some(f => f.rule === "ldo_dropout"));
if (ldoFail) out.push({ rule_id: "L-LDO-DROPOUT", scope: "block_type", field: "topology", op: "neq", value: "LDO", level: "red",
  reason: "Single-cell Li-ion (Vbat_min " + req.vin_min_v + " V) with a 3.3 V rail: " + ldoFail.mpn + " failed dropout (" + ldoFail.failures[0].expected + "). Use buck-boost.", source_checkpoint: "code_checks", source_review_id: rid, active: true, created_at: now });
const sw = ($ref.checkpoint2swaps.result.decisions || []).filter(d => d.verdict === "auto_rejected" && d.to);
for (const d of sw.slice(0, 2)) out.push({ rule_id: "L-AVOID-" + d.to, scope: "global", field: "mpn", op: "neq", value: d.to, level: "red",
  reason: "Swap " + d.from + " -> " + d.to + " auto-rejected at checkpoint 2: " + String(d.reason).slice(0, 160), source_checkpoint: "checkpoint_2", source_review_id: rid, active: true, created_at: now });
const h = [$ref.cp1merge && $ref.cp1merge.result, null].filter(Boolean)[0];
if (h && h.verdict === "pushed_back" && h.comments) out.push({ rule_id: "L-H1-" + rid, scope: "global", field: "note", op: "eq", value: h.comments, level: "yellow", reason: "Architecture push-back: " + h.comments, source_checkpoint: "checkpoint_1", source_review_id: rid, active: false, created_at: now });
const fresh = out.filter(r => !existing.has(r.rule_id));
return { new_rules: fresh, all_learned: out, detail: fresh.length ? fresh.length + " new rule(s): " + fresh.map(r => r.rule_id + " " + r.field + " " + r.op + " " + JSON.stringify(r.value)).join("; ") : "no new rules (" + out.length + " already known)" };
