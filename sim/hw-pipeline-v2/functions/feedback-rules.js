// Feedback Rules (HW Design Pipeline v2): validates the Feedback Rule Writer's proposals with the same checks as
// Extract Rules, inserts the accepted ones into company_rules, and marks the feedback rows processed, all BEFORE
// Load Rules, so Rules Summary (and every agent prompt and score after it) already includes them.
// Never fails the run: on a write error the rows stay unprocessed and the end-of-run chain retries them.
const WS = "7b81b770-63cb-4230-81c5-0382ae73c9c1";
const FEEDBACK = "tbl_aaf2ea289d0f4bceadeced0bd5307e5e", RULES = "tbl_e9fe0bde8ed3491484aefc30ec065484";
const pre = $ref.feedbackprepass.result;
const rid = $ref.initrun.result.run_id, now = new Date().toISOString();
const lessons = pre.lessons || [], fbRows = pre.feedback_rows || [];
if (!lessons.length) return { new_rules: [], rejected: [], detail: pre.detail };
const lessonById = Object.fromEntries(lessons.map(l => [l.id, l]));

const LIFECYCLES = ["active", "nrnd", "obsolete", "last_time_buy", "discontinued", "unknown"];
const TOPOLOGIES = ["ldo", "buck", "boost", "buck-boost"];
const isStrList = v => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every(x => typeof x === "string" && x.trim() && x.length <= 120);
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= (max || 120);
const ALLOWED = {
  manufacturer: { neq: v => isStr(v), not_in: isStrList },
  mpn: { neq: v => isStr(v), not_in: isStrList },
  lifecycle: { in: v => isStrList(v) && v.every(x => LIFECYCLES.includes(x.toLowerCase())) && v.map(x => x.toLowerCase()).includes("active"),
               not_in: v => isStrList(v) && v.every(x => LIFECYCLES.includes(x.toLowerCase())) && !v.map(x => x.toLowerCase()).includes("active") },
  ncnr: { neq: v => v === true || v === "true" },
  topology: { neq: v => isStr(v) && TOPOLOGIES.includes(v.toLowerCase()) },
  guidance: { neq: v => isStr(v, 300) },
};
// DigiKey often lists the short name ("Raytac"), so also match the name without its company suffix.
const SUFFIX = /[\s,]+(corporation|corp\.?|incorporated|inc\.?|limited|ltd\.?|co\.?,? ?ltd\.?|co\.?|company|gmbh|ag|s\.?a\.?|plc|llc|technology|technologies|semiconductor|electronics)$/i;
const variants = n => { const out = [n.trim()]; let s = n.trim(); for (let i = 0; i < 3; i++) { const t = s.replace(SUFFIX, "").trim(); if (!t || t === s) break; out.push(t); s = t; } return out; };
const parseValue = p => { if (p.value !== undefined && p.value_json === undefined) return p.value; try { return JSON.parse(p.value_json); } catch { return p.value_json; } };
const slug = s => String(s).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28);
const sig = r => r.field + "|" + r.op + "|" + JSON.stringify(Array.isArray(r.value) ? [...r.value].map(String).map(s => s.toLowerCase()).sort() : String(r.value).toLowerCase());
const existing = pre.rules || [];
const seen = new Set(existing.map(sig)), ids = new Set(existing.map(r => r.rule_id));
const accepted = [], rejected = [];

let proposals = $ref.feedbackrulewriter.rules;
if (typeof proposals === "string") { try { proposals = JSON.parse(proposals); } catch { proposals = []; } }
if (!Array.isArray(proposals)) proposals = (proposals && proposals.rules) || [];
for (const p of proposals.slice(0, 8)) {
  const field = String(p.field || "").trim(), op = String(p.op || "").trim(), value = parseValue(p);
  const evidence = (Array.isArray(p.evidence) ? p.evidence : [p.evidence]).filter(e => lessonById[e]);
  const why = [];
  if (!ALLOWED[field]) why.push("field '" + field + "' not allowed");
  else if (!ALLOWED[field][op]) why.push("op '" + op + "' not allowed for " + field);
  else if (!ALLOWED[field][op](value)) why.push("value " + JSON.stringify(value) + " invalid for " + field + " " + op);
  if (!evidence.length) why.push("cites no feedback row");
  if (!isStr(p.reason, 400)) why.push("missing reason");
  const rule = { field, op, value: field === "topology" ? String(value).toUpperCase().replace("BUCK-BOOST", "buck-boost") : value };
  if (!why.length && field === "manufacturer") { rule.op = "not_in"; rule.value = [...new Set([].concat(value).flatMap(variants))].slice(0, 20); }
  if (!why.length && seen.has(sig(rule))) why.push("duplicate of an active rule");
  if (why.length) { rejected.push({ field, op, value, why }); continue; }
  const src = lessonById[evidence[0]];
  let rule_id = "L-FB-" + (field === "guidance" ? "G-" + slug(String(value).split(" ").slice(0, 4).join(" ")) : slug(field) + "-" + slug(Array.isArray(rule.value) ? rule.value[0] : rule.value));
  while (ids.has(rule_id)) rule_id += "-2";
  ids.add(rule_id); seen.add(sig(rule));
  accepted.push({ rule_id, scope: field === "topology" ? "block_type" : "global", field, op: rule.op, value: rule.value,
    level: field === "guidance" ? "yellow" : (p.level === "yellow" ? "yellow" : "red"),
    reason: String(p.reason).trim().slice(0, 400) + " [feedback " + evidence.map(e => lessonById[e].feedback_id || e).join(", ") + "]",
    source_checkpoint: "feedback", source_review_id: src.feedback_id || rid, active: true, created_at: now });
}
const new_rules = accepted.slice(0, 5);
const H = { "X-API-Key": String($env.SIM_CACHE_KEY).trim(), "Content-Type": "application/json" };
const notes = [];
try {
  if (new_rules.length) {
    const r = await fetch("https://www.sim.ai/api/v2/tables/" + RULES + "/rows", { method: "POST", headers: H, body: JSON.stringify({ workspaceId: WS, rows: new_rules }) });
    if (!r.ok) throw new Error("insert rules HTTP " + r.status + ": " + (await r.text()).slice(0, 160));
  }
  const m = await fetch("https://www.sim.ai/api/v2/tables/" + FEEDBACK + "/rows/bulk-update", { method: "POST", headers: H,
    body: JSON.stringify({ workspaceId: WS, updates: fbRows.map(r => ({ rowId: r.id, data: { processed: true, processed_run: rid } })) }) });
  if (!m.ok) notes.push("mark processed HTTP " + m.status);
} catch (e) {
  return { new_rules: [], rejected, error: String(e && e.message || e), detail: "feedback rules not saved (end-of-run chain will retry): " + String(e && e.message || e).slice(0, 200) };
}
return { new_rules, rejected,
  detail: (new_rules.length ? new_rules.length + " rule(s) learned from feedback before this run: " + new_rules.map(r => r.rule_id + " " + r.field + " " + r.op + " " + JSON.stringify(r.value)).join("; ") : "no rules from feedback") +
    " | " + fbRows.length + " feedback row(s) processed, " + rejected.length + " rejected" + (notes.length ? " | " + notes.join("; ") : "") };
