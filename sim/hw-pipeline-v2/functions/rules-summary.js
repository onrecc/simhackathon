const rows = ($ref.loadrules.rows || []).map(r => r.data);
return { rules: rows, count: rows.length, detail: rows.length + " active rules: " + rows.map(r => r.rule_id + " " + r.field + " " + r.op + " " + JSON.stringify(r.value)).join("; ") };
