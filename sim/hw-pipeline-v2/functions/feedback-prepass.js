// Feedback Prepass (HW Design Pipeline v2): runs BEFORE Load Rules, so a correction a person left in the
// `feedback` table after an earlier run shapes THIS run's requirements, architecture and parts.
// Reads unprocessed feedback rows and the active company_rules, and builds the prompt for Feedback Rule Writer.
// Never fails the run: on any error it returns no lessons and the end-of-run chain picks the rows up instead.
const WS = "7b81b770-63cb-4230-81c5-0382ae73c9c1";
const FEEDBACK = "tbl_aaf2ea289d0f4bceadeced0bd5307e5e", RULES = "tbl_e9fe0bde8ed3491484aefc30ec065484";
const rid = $ref.initrun.result.run_id;
async function rows(table) {
  const res = await fetch("https://www.sim.ai/api/v2/tables/" + table + "/query", { method: "POST",
    headers: { "X-API-Key": String($env.SIM_CACHE_KEY).trim(), "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: WS, limit: 200 }) });
  if (!res.ok) throw new Error(table + " query HTTP " + res.status);
  return ((await res.json()).data || []);
}
try {
  const fb = (await rows(FEEDBACK)).filter(r => r && r.data && r.data.processed !== true && String(r.data.comment || "").trim()).slice(0, 20);
  if (!fb.length) return { lessons: [], feedback_rows: [], rules: [], prompt: "No feedback. Return an empty rules list.", detail: "no unprocessed feedback" };
  const rules = (await rows(RULES)).map(r => r.data).filter(r => r && r.active !== false);
  const lessons = fb.map((r, i) => { const f = r.data; return { id: "E" + (i + 1), source: "feedback", kind: "human", mpn: f.mpn || undefined, feedback_id: f.feedback_id, row_id: r.id,
    text: ("Reviewer feedback" + (f.run_id ? " on run " + f.run_id : "") + (f.checkpoint ? " (" + f.checkpoint + ")" : "") + (f.verdict ? ", " + f.verdict : "") + (f.mpn ? ", part " + f.mpn : "") + ": " + f.comment).slice(0, 600) }; });
  const ruleText = rules.map(r => r.rule_id + ": " + r.field + " " + r.op + " " + JSON.stringify(r.value) + (r.reason ? " (" + String(r.reason).slice(0, 120) + ")" : "")).join("\n") || "(none)";
  const prompt = "Run " + rid + " is about to start. Turn this human feedback from earlier runs into company rules it must follow.\n\nLESSONS:\n" +
    lessons.map(l => l.id + " [feedback, human] " + l.text).join("\n") + "\n\nRULES ALREADY ACTIVE (do not repeat these):\n" + ruleText;
  return { lessons, rules, prompt, feedback_rows: fb.map(r => ({ id: r.id, feedback_id: r.data.feedback_id })),
    detail: fb.length + " unprocessed feedback row(s): " + fb.map(r => r.data.feedback_id || r.id).join(", ") };
} catch (e) {
  return { lessons: [], feedback_rows: [], rules: [], prompt: "No feedback. Return an empty rules list.", detail: "feedback prepass skipped: " + String(e && e.message || e).slice(0, 200) };
}
