// Extract Rules (HW Design Pipeline v2): validates the rules the Rule Writer agent proposed from this run's
// lessons (Collect Lessons) and returns the ones safe to save. Output shape is unchanged, so the Save Rules
// loop works as before: { new_rules, all_learned, detail } plus rejected / feedback_rows for the audit trail.
//
// Why validate in code: company_rules predicates are checked against EVERY part (src/score.ts ignores scope),
// so only fields that make sense for every part may become hard rules. Anything else is saved as a
// prompt-only "guidance" rule (field guidance, op neq): it always holds in score.ts, so it never flags a part,
// but its text reaches the Requirements / Architecture / Parts prompts through Rules Summary.
const rid = $ref.initrun.result.run_id;
const now = new Date().toISOString();
const existing = ($ref.rulessummary.result.rules || []);
const lessons = ($ref.collectlessons.result.lessons || []);
const lessonById = Object.fromEntries(lessons.map(l => [l.id, l]));

const LIFECYCLES = ["active", "nrnd", "obsolete", "last_time_buy", "discontinued", "unknown"];
const TOPOLOGIES = ["ldo", "buck", "boost", "buck-boost"];
const isStrList = v => Array.isArray(v) && v.length > 0 && v.length <= 20 && v.every(x => typeof x === "string" && x.trim() && x.length <= 120);
const isStr = (v, max) => typeof v === "string" && v.trim().length > 0 && v.length <= (max || 120);
// field -> allowed ops -> value check. Everything here is safe to evaluate on every part.
// Deliberately NOT allowed: stock (Rules Summary sets it from the run's min_stock input, a learned threshold
// would override that forever), leadWeeks / normallyStocking (often missing on a part, and a missing value
// fails the predicate, so the rule would turn every such part red). Those lessons become guidance instead.
const ALLOWED = {
  manufacturer: { neq: v => isStr(v), not_in: isStrList },
  mpn: { neq: v => isStr(v), not_in: isStrList },
  lifecycle: { in: v => isStrList(v) && v.every(x => LIFECYCLES.includes(x.toLowerCase())) && v.map(x => x.toLowerCase()).includes("active"),
               not_in: v => isStrList(v) && v.every(x => LIFECYCLES.includes(x.toLowerCase())) && !v.map(x => x.toLowerCase()).includes("active") },
  ncnr: { neq: v => v === true || v === "true" },
  topology: { neq: v => isStr(v) && TOPOLOGIES.includes(v.toLowerCase()) },          // electrical checks + CP1 gate, scope block_type
  guidance: { neq: v => isStr(v, 300) },                                               // prompt-only lesson
};

function parseProposals(raw) {
  let x = raw;
  if (typeof x === "string") { try { x = JSON.parse(x); } catch { const m = x.match(/\[[\s\S]*\]/); try { x = m ? JSON.parse(m[0]) : []; } catch { x = []; } } }
  if (x && !Array.isArray(x) && Array.isArray(x.rules)) x = x.rules;
  return Array.isArray(x) ? x : [];
}
// Manufacturer predicates match the exact DigiKey name (score.ts), so "Raytac" would never match
// "Raytac Corporation". Expand short names to every full manufacturer name seen in this run.
const KNOWN_MFRS = [...new Set([].concat(
  (($ref.reviewstage.result || {}).lines || []).map(l => l.part && l.part.manufacturer),
  (($ref.checkpoint2swaps.result || {}).lines || []).map(l => l.manufacturer)
).filter(m => typeof m === "string" && m.trim()))];
// DigiKey often lists the short name ("Raytac"), so also match the name without its company suffix.
const SUFFIX = /[\s,]+(corporation|corp\.?|incorporated|inc\.?|limited|ltd\.?|co\.?,? ?ltd\.?|co\.?|company|gmbh|ag|s\.?a\.?|plc|llc|technology|technologies|semiconductor|electronics)$/i;
const variants = n => { const out = [n.trim()]; let s = n.trim(); for (let i = 0; i < 3; i++) { const t = s.replace(SUFFIX, "").trim(); if (!t || t === s) break; out.push(t); s = t; } return out; };
function expandMfrs(list) {
  list = list.flatMap(variants);
  const out = new Set(list);
  for (const v of list) { const lv = v.toLowerCase(); for (const m of KNOWN_MFRS) { const lm = m.toLowerCase(); if (lm.includes(lv) || lv.includes(lm)) out.add(m); } }
  return [...out].slice(0, 20);
}
function parseValue(p) {
  if (p.value !== undefined && p.value_json === undefined) return p.value;
  try { return JSON.parse(p.value_json); } catch { return p.value_json; }
}
const slug = s => String(s).toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28);
const sig = r => r.field + "|" + r.op + "|" + JSON.stringify(Array.isArray(r.value) ? [...r.value].map(String).map(s => s.toLowerCase()).sort() : String(r.value).toLowerCase());

const seen = new Set(existing.map(sig));
const ids = new Set(existing.map(r => r.rule_id));
const accepted = [], rejected = [];

function consider(p, origin) {
  const field = String(p.field || "").trim(), op = String(p.op || "").trim();
  const value = parseValue(p);
  const evidence = (Array.isArray(p.evidence) ? p.evidence : [p.evidence]).filter(e => lessonById[e]);
  const why = [];
  if (!ALLOWED[field]) why.push("field '" + field + "' is not enforceable on every part (allowed: " + Object.keys(ALLOWED).join(", ") + ")");
  else if (!ALLOWED[field][op]) why.push("op '" + op + "' not allowed for " + field);
  else if (!ALLOWED[field][op](value)) why.push("value " + JSON.stringify(value) + " invalid for " + field + " " + op);
  if (!evidence.length) why.push("cites no lesson from this run");
  if (!isStr(p.reason, 400)) why.push("missing reason");
  const rule = { field, op, value: field === "topology" ? String(value).toUpperCase().replace("BUCK-BOOST", "buck-boost") : value };
  if (!why.length && field === "manufacturer") { rule.op = "not_in"; rule.value = expandMfrs(op === "neq" ? [value] : value); }
  if (!why.length && seen.has(sig(rule))) why.push("duplicate of an active rule");
  if (why.length) { rejected.push({ proposal: { field, op, value, reason: p.reason, evidence: p.evidence }, origin, why }); return; }
  const src = lessonById[evidence[0]];
  let rule_id = "L-" + (field === "guidance" ? "G-" + slug(String(value).split(" ").slice(0, 4).join(" ")) : slug(field) + "-" + slug(Array.isArray(value) ? value.join("-") : value));
  while (ids.has(rule_id)) rule_id += "-2";
  ids.add(rule_id); seen.add(sig(rule));
  accepted.push({
    rule_id, scope: field === "topology" ? "block_type" : "global", field, op: rule.op, value: rule.value,
    level: field === "guidance" ? "yellow" : (p.level === "yellow" ? "yellow" : "red"),
    reason: String(p.reason).trim().slice(0, 400) + " [evidence " + evidence.join(", ") + "]",
    source_checkpoint: src.source, source_review_id: src.feedback_id || rid, active: true, created_at: now,
  });
}

// 0. Rules from Maya's review (Maya Plan Pack validates them itself, including policy rows such as
//    waive_stock_for_mpn): pass through unchanged, ahead of and not counted against the cap below.
const mayaRules = ((($ref.mayaplanpack && $ref.mayaplanpack.result) || {}).rules || []).filter(r => r && r.rule_id && !ids.has(r.rule_id));
for (const r of mayaRules) { ids.add(r.rule_id); if (r.field && r.op) seen.add(sig(r)); }

// 1. Claude's proposals (Rule Writer agent, structured output).
const proposals = parseProposals($ref.rulewriter.rules);
for (const p of proposals.slice(0, 8)) consider(p, "rule_writer");

// 2. Deterministic fallback (the original Extract Rules patterns), so learning still works if the agent
//    returns nothing. Duplicates of Claude's rules are dropped by the signature check.
const ldo = lessons.find(l => l.source === "code_checks" && l.rule === "ldo_dropout" && String(l.topology).toUpperCase() === "LDO");
if (ldo) consider({ field: "topology", op: "neq", value: "LDO", level: "red", evidence: [ldo.id],
  reason: "LDO failed the dropout check on this supply (" + ldo.text.slice(0, 160) + "); use a buck-boost." }, "fallback");
for (const l of lessons.filter(l => l.source === "checkpoint_2" && l.kind === "failure" && l.mpn).slice(0, 2))
  consider({ field: "mpn", op: "neq", value: l.mpn, level: "red", evidence: [l.id], reason: l.text.slice(0, 300) }, "fallback");

const new_rules = mayaRules.concat(accepted.slice(0, 5));
for (const r of accepted.slice(5)) rejected.push({ proposal: r, origin: "cap", why: ["more than 5 new rules in one run"] });
const fbRows = $ref.collectlessons.result.feedback_rows || [];
return {
  new_rules, all_learned: new_rules, rejected, feedback_rows: fbRows,
  proposals: proposals.length, lessons: lessons.length,
  detail: (new_rules.length ? new_rules.length + " new rule(s): " + new_rules.map(r => r.rule_id + " " + r.field + " " + r.op + " " + JSON.stringify(r.value)).join("; ") : "no new rules") +
    " | " + (mayaRules.length ? mayaRules.length + " from Maya's review, " : "") + lessons.length + " lesson(s), " + proposals.length + " proposal(s), " + rejected.length + " rejected" + (fbRows.length ? ", " + fbRows.length + " feedback row(s) processed" : ""),
};
