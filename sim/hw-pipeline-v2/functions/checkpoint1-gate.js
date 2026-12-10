const rules = $ref.rulessummary.result.rules || [];
const rawTopo = String($ref.architectureagent.power_topology || "").toLowerCase();
const topo = /buck|boost|switch/.test(rawTopo) ? "switching (" + rawTopo.slice(0, 40) + ")" : /ldo|linear/.test(rawTopo) ? "ldo" : rawTopo;
const blocks = $ref.architectureagent.blocks || [];
const v = [];
for (const r of rules) { if (r.active === false || r.scope !== "block_type" || r.field !== "topology") continue;
  if (r.op === "neq" && topo.includes(String(r.value).toLowerCase())) v.push(r.rule_id + ": topology must not be " + r.value + " (" + r.reason + ")"); }
const verdict = v.length ? "auto_rejected" : "auto_approved";
return { verdict, violations: v, constraint: v.join("; "),
  detail: verdict === "auto_approved" ? "Architecture (" + blocks.length + " blocks, power: " + $ref.architectureagent.power_topology + ") violates no active rule" : "Pushed back: " + v.join("; ") + " -> passed to part selection as a hard constraint" };
