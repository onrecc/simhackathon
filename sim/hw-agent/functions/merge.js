const b = $ref.bomreviewstage.result;
const d = $ref.hwdesignpipelinev2.result;
const diff = $ref.diffbom.result;
const cr = $ref.changereview.content;
const pick = (r) => (r && typeof r === 'object' && r.data && typeof r.data === 'object' ? r.data : r);
let change_review = null;
if (diff) {
  let judged = null;
  try { const m = String(cr || '').match(/\{[\s\S]*\}/); judged = m ? JSON.parse(m[0]) : null; } catch (e) { judged = null; }
  change_review = { count: diff.count, unchanged_refs: diff.unchanged_refs, diff: diff.changes, verdict: judged ? judged.verdict : 'needs_review', summary: judged ? judged.summary : 'Claude reply could not be parsed', changes: judged ? judged.changes : [], raw: judged ? undefined : cr };
}
if (b) return { mode: diff ? 'bom_change' : 'bom', ...pick(b), change_review };
if (d) return { mode: 'spec', ...pick(d) };
return { mode: 'error', error: 'child workflow returned nothing' };