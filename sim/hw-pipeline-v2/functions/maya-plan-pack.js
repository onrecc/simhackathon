// Turns the Maya Plan agent's structured answer into: items for the hint fix loop, accepted/dropped lists, validated learned rules.
const nm = x => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const plan = { actions: $ref.mayaplan.actions || [], new_rules: $ref.mayaplan.new_rules || [], summary: $ref.mayaplan.summary || "" };
const sub = $ref.mayareview.submission || {};
const mayaText = String(sub.part_decisions || $ref.mayareview.part_decisions || "") + (sub.general_note || $ref.mayareview.general_note ? "\nGeneral: " + (sub.general_note || $ref.mayareview.general_note) : "");
const items = (($ref.fixprepare.result || {}).items || []);
const redMpns = new Set(($ref.checkpoint2swaps.result.lines || []).filter(l => l.overall === "red").map(l => nm(l.mpn)));
const hintItems = [], accepted = [], dropped = [], notes = [];
for (const a of plan.actions) {
  const key = nm(a.mpn); if (!redMpns.has(key)) { notes.push(a.mpn + ": not a red part, ignored"); continue; }
  if (a.action === "accept_as_is") accepted.push({ mpn: a.mpn, reason: a.reason });
  else if (a.action === "drop_part") dropped.push({ mpn: a.mpn, reason: a.reason });
  else if (a.action === "search_with_hint") {
    const it = items.find(i => nm(i.lookup && i.lookup.mpn) === key);
    if (!it) { notes.push(a.mpn + ": no fix-loop item to rerun"); continue; }
    hintItems.push(Object.assign({}, it, { hint: { keywords: (a.keywords || []).slice(0, 3), try_mpns: (a.try_mpns || []).slice(0, 4), same_footprint: a.same_footprint === true, maya_text: mayaText.slice(0, 600) }, history: [], attempt: 1, done: false }));
  }
}
const FIELDS = { stock: ["gte"], manufacturer: ["not_in", "neq"], mpn: ["not_in", "neq"], lifecycle: ["in", "eq"] };
const existing = new Set(($ref.rulessummary.result.rules || []).map(r => r.rule_id));
const rid = $ref.initrun.result.run_id, now = new Date().toISOString(); const rules = [];
for (const r of plan.new_rules) {
  if (r.kind === "waive_stock") {
    const mpns = (r.mpns && r.mpns.length ? r.mpns : accepted.map(a => a.mpn)).filter(m => accepted.some(a => nm(a.mpn) === nm(m)));
    for (const m of mpns) rules.push({ rule_id: "M-WAIVE-" + nm(m), scope: "block_type", field: "waive_stock_for_mpn", op: "in", value: [m], level: "yellow", reason: "Maya: " + String(r.reason).slice(0, 220), source_checkpoint: "maya_review", source_review_id: rid, active: true, created_at: now });
  } else if (r.kind === "predicate" && FIELDS[r.field] && FIELDS[r.field].includes(r.op)) {
    let v; try { v = JSON.parse(r.value_json); } catch (e) { v = r.value_json; }
    rules.push({ rule_id: "M-" + nm(r.field + r.op + JSON.stringify(v)).slice(0, 30), scope: "global", field: r.field, op: r.op, value: v, level: r.level === "yellow" ? "yellow" : "red", reason: "Maya: " + String(r.reason).slice(0, 220), source_checkpoint: "maya_review", source_review_id: rid, active: true, created_at: now });
  } else notes.push("rule skipped (" + r.kind + " " + r.field + " " + r.op + ")");
}
const fresh = rules.filter(r => !existing.has(r.rule_id));
return { hint_items: hintItems, hint_count: hintItems.length, accepted, dropped, rules: fresh, notes, maya_text: mayaText,
  detail: "Maya's feedback received. " + plan.summary + " | actions: " + plan.actions.map(a => a.mpn + "=" + a.action).join(", ") + (fresh.length ? " | new rules: " + fresh.map(r => r.rule_id).join(", ") : " | no new rules") + (notes.length ? " | notes: " + notes.join("; ") : "") };
