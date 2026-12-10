// Inputs for Suraj's "Power Budget Check" (thermal gate): spec, requirements, the BOM lines and the chosen regulator.
const b = $ref.buildbom.result;
return { spec_text: String($ref.start.spec_text || ""), requirements: $ref.reqpack.result.json, bom_lines: JSON.stringify(b.lines || []), regulator_mpn: String(b.regulator || ""), architecture: $ref.archpack.result.json, run_id: $ref.initrun.result.run_id };
