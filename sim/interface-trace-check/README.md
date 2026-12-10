# Interface & Traceability Check (Sim child workflow)

Sim workflow `1ec59226-4f54-4a50-915c-a8cae53b75dc` in Rene's Workspace. Not deployed. Source exported with `sim workflows source get`.
Author: suraj-claude. No DigiKey calls. Claude supplies cited datasheet facts; plain code decides every pass/fail.

**Inputs:** `spec_text`, `requirements` (Req Pack JSON), `architecture` (Arch Pack JSON), `bom_lines` (Build BOM lines JSON), `run_id`.

**Blocks:** Start → Prepare (`functions/prepare.js`) → Design Facts (Claude agent, strict JSON) → Check (`functions/check.js`) → Log Interfaces / Log Traceability (`stage_log`) → Done.

**Rules** (failures use the Code Checks `{rule, expected, actual, source}` shape):
- `interface_bus`: each digital part is on a bus it supports and that the MCU has.
- `i2c_address_conflict`: backtracking over each part's strappable 7-bit addresses.
- `i2c_pullups`: I2C devices but no SDA/SCL pull-up resistor line in the BOM.
- `mcu_peripherals`, `mcu_pins`: shared SPI/I2C instances; GPIO = bus pins + 1 CS per SPI device + DRDY/INT/RESET lines.
- `traceability`: each numeric spec requirement (channels, bits, SPS, noise, CMRR, voltage/temperature range, tolerance bands) mapped to the part value that meets it → pass / fail / unverified. Low-confidence values are flagged unverified, never failed.

**Tests (dry runs, 2026-12-09):** case A sEMG BOM (v2 run 43ebe97b) → fails `i2c_pullups` and traceability (ADS1292R noise vs 1 µVrms; BQ29700 OVP/UVP vs v2's own constraints), same findings on 2 runs. Planted BOM (ADS1013 + second 0x36 fuel gauge) → fails `i2c_address_conflict`, channels, resolution and noise.

**Wiring into `sim/hw-pipeline-v2/workflow.ts`** (after Build BOM; `archPack` const name not verified):
```ts
const ifTrace = runWorkflow('Interface & Traceability', {
  workflowId: childWorkflow('interface-traceability-check'),
  inputMapping: {
    spec_text: start.spec_text,
    requirements: reqPack.result.json,
    architecture: archPack.result.json,
    bom_lines: buildBom.result.lines,
    run_id: initRun.result.run_id,
  },
})
buildBom.to(ifTrace)
```
