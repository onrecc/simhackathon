// Mark Feedback (HW Design Pipeline v2): after Save Rules, mark the feedback rows this run learned from as
// processed, so the next run does not learn the same correction twice. Uses Sim's bulk-update (merge patch).
// Never fails the run: on any error it reports and the rows are simply read again next run.
const rows = $ref.extractrules.result.feedback_rows || [];
if (!rows.length) return { updated: 0, detail: "no feedback rows to mark" };
const rid = $ref.initrun.result.run_id;
try {
  const res = await fetch("https://www.sim.ai/api/v2/tables/tbl_aaf2ea289d0f4bceadeced0bd5307e5e/rows/bulk-update", {
    method: "POST",
    headers: { "X-API-Key": String($env.SIM_CACHE_KEY).trim(), "Content-Type": "application/json" },
    body: JSON.stringify({ workspaceId: "7b81b770-63cb-4230-81c5-0382ae73c9c1",
      updates: rows.map(r => ({ rowId: r.id, data: { processed: true, processed_run: rid } })) }),
  });
  const ok = res.ok;
  return { updated: ok ? rows.length : 0, detail: ok ? rows.length + " feedback row(s) marked processed by " + rid : "bulk-update HTTP " + res.status + ": " + (await res.text()).slice(0, 200) };
} catch (e) {
  return { updated: 0, detail: "mark feedback failed: " + String(e && e.message || e).slice(0, 200) };
}
