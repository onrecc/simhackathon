const a = $ref.requirementsagent; const o = { power_source: a.power_source, vin_min_v: a.vin_min_v, vin_max_v: a.vin_max_v, rail_v: a.rail_v, rail_max_ma: a.rail_max_ma, channels: a.channels, interfaces: a.interfaces, constraints: a.constraints };
return { json: JSON.stringify(o), obj: o };
