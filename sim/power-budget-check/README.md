# Power Budget Check (Sim child workflow)

Sim workflow `4ac964ce-1daf-4a6c-9ca2-39211d2b1847` in Rene's Workspace. Not deployed. Source exported with `sim workflows source get`.
Author: suraj-claude. No DigiKey calls. Claude supplies per-part current and unknown-regulator facts with citations; plain code decides.

**Inputs:** `spec_text`, `requirements`, `bom_lines`, `regulator_mpn`, optional `battery_mah`, `runtime_target_h`, `ambient_c`, `run_id`.

**Blocks:** Start → Prepare (`functions/prepare.js`) → Current Profile (Claude agent) → Budget (`functions/budget.js`) → log to `stage_log` → Done.

**Gate:** `thermal`: Tj = Ta + Pd × θJA ≤ Tjmax − 20 °C (LDO Pd = (Vin_max − Vout) × I + Vin_max × Iq; switcher Pd from efficiency), including regulators outside v2's PART_FACTS.
Battery life, rail budget and current headroom are already gated by v2's Code Checks (Rene's electrical bundle), so here the duty-cycle/sleep-aware runtime is an info-only warning (`duty_cycle_runtime_below_target`).

**Tests (dry runs):** 12 V input on AMS1117 fails thermal (~155 °C); sEMG 100 mAh / 168 h passes with the runtime warning.

**Wiring:** one `runWorkflow` block after Build BOM with `spec_text: start.spec_text, requirements: reqPack.result.json, bom_lines: buildBom.result.lines, regulator_mpn: buildBom.result.regulator, run_id: initRun.result.run_id`.
