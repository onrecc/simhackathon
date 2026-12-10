const rid = "v2-" + new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
return { run_id: rid, started_at: new Date().toISOString(), unattended: $ref.start.unattended !== false };
