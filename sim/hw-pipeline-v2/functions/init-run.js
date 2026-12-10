// run_id: optional Start input (the web site sends its own id so it can read stage_log rows live)
const given = String($ref.start.run_id || "").trim();
const rid = given || "v2-" + new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
return { run_id: rid, started_at: new Date().toISOString(), unattended: $ref.start.unattended !== false };
