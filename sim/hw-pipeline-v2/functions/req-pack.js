const a = $ref.requirementsagent;
// Everything the checks test, plus what the requirements agent inferred from context or decided itself
// (assumptions), so the architecture / parts agents and the reviewer see which values were not in the spec.
const o = { power_source: a.power_source, vin_min_v: a.vin_min_v, vin_max_v: a.vin_max_v, rail_v: a.rail_v, rail_max_ma: a.rail_max_ma,
  battery_mah: a.battery_mah || 0, runtime_h: a.runtime_h || 0, channels: a.channels, interfaces: a.interfaces, constraints: a.constraints,
  assumptions: Array.isArray(a.assumptions) ? a.assumptions : [] };
const decided = o.assumptions.filter(x => x.basis === "decided"), ctx = o.assumptions.filter(x => x.basis === "context");
const detail = (o.battery_mah ? "battery " + o.battery_mah + " mAh, runtime target " + o.runtime_h + " h; " : "no battery; ") +
  (decided.length ? "decided: " + decided.map(x => x.field + "=" + x.value).join(", ") + "; " : "") + (ctx.length ? "from context: " + ctx.map(x => x.field + "=" + x.value).join(", ") : "");
return { json: JSON.stringify(o), obj: o, assumptions: o.assumptions, detail };
