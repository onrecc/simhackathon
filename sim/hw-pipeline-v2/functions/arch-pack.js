const a = $ref.architectureagent; const o = { blocks: a.blocks, connections: a.connections, power_topology: a.power_topology, rationale: a.rationale };
return { json: JSON.stringify(o), obj: o };
