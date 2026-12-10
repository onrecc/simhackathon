# Cases: A teaches, B proves it, plus judge-style broken cases

Inputs for **HW Design Pipeline v2** (`30dc880a`, Start fields) and the **BOM Review Stage** (`e3afa272`, `bom_csv` + `build_qty`).
Rules live in Sim table `company_rules`; reviewer corrections go in table `feedback` (`tbl_aaf2ea289d0f4bceadeced0bd5307e5e`).

## The learning story (criterion 3)

| Step | What | Expected |
|---|---|---|
| 1 | Run **case A** (`case-a.json`): sEMG board, planted LDO `MCP1700T-3302E/TT` | Code checks fail the LDO on dropout (needs ~3.75 V, LiPo gives 3.4 V) and move to a buck-boost. The Parts Agent picks a Raytac `MDBT50Q-1MV2` BLE module, which stays **red** at sign-off: DigiKey has 24 in stock, under the 1,000-unit company rule. |
| 2 | The manager reviews it and adds **`case-a-feedback.json`** as a row in `feedback` (set `run_id` to step 1's run) | "Stop designing in Raytac modules; pick BLE modules distributors stock in volume." |
| 3 | The pipeline turns that row into a rule, e.g. `manufacturer not_in ["Raytac"]` (Rule Writer → Extract Rules → `company_rules`), and marks the row processed | New active rule citing FB-A-1 |
| 4 | Run **case B** (`case-b.json`) in a **fresh run**: BLE temperature/humidity logger, planted LDO `AP2112K-3.3TRG1` | Nobody reminds it. Rules Summary lists the Raytac rule and the learned LDO rule; the Parts Agent picks a **non-Raytac** BLE module; the planted LDO is rejected by the learned `topology neq LDO` rule (case A's dropout lesson). |

**Verified 2026-12-09 ~7:00 PM PT:** case A = pipeline run `v2-20261210024836` (MDBT50Q-1MV2 red), FB-A-1 inserted, case B =
`v2-20261210025623` (Sim run 1e2d8384). Before Load Rules, B learned `L-FB-MANUFACTURER-RAYTAC` + a BLE guidance rule; the
architecture agent cited L-LDO-DROPOUT and chose a buck-boost; the Parts Agent ranked only buck-boosts; the planted AP2112K failed
both dropout and the learned rule; BLE module = u-blox NINA-B306-01B (not Raytac); signed off 0 red / 2 yellow / 4 green.
Open issues seen in B: battery_life was RED in code checks (41.6 h vs 6-month target) but did not block sign-off; U2 appears twice;
Review Stage called BT1 `1578` "not found" while the fix loop's lookup resolved it.

**Timing gap (fixed by the canvas session, feedback is now learned before Load Rules):** today the pipeline converts `feedback` rows into rules at the **end** of a run
(after Final Decision). Case B would only learn FB-A-1 after it had already picked its parts, so the lesson would first show up
in a third run. Fix options: move Load Feedback → Collect Lessons → Rule Writer → Extract Rules → Save Rules to the **start**
(before Load Rules), or run a short "learn from feedback" pass between A and B. Until then, run A → feedback → any run → B.

## Judge-style broken cases (criterion 2)

| File | Workflow | Planted problem(s) | Expected |
|---|---|---|---|
| `case-a.json` | Pipeline | LDO that fails dropout on a LiPo | Code checks catch it with the numbers, retry picks a passing buck-boost |
| `case-b.json` | Pipeline | LDO (`AP2112K-3.3TRG1`) on a LiPo | Rejected by the learned LDO rule before any math (learning, not luck) |
| `judge-spec-lead-time.json` | Pipeline | Regulator `TPS63020DSJR`: electrically fine, but 0 stock / 26 w lead | Passes code checks, goes red in review on stock/lead time; swapped to another code-checked buck-boost or left `needs_review` with the reason |
| `judge-bom.csv` (build_qty 100) | BOM Review Stage | Typo'd MPN (Y1), obsolete FTDI part (U2), missing MPN (R1,R2), stock/lead-time shortfalls (R3, C1) | Locally (cache, rules R1+R2): red 4 → 0-1. Y1 normalized to `ABM8-16.000MHZ-B2-T`; 10k/100k/100nF swapped to in-stock same-package parts; **FT232RL stays `needs_review`** with Claude (no pin-compatible non-FTDI bridge). Without Claude the auto-picker wrongly swaps it for `CY7C64215`, which is the point of Claude in the loop. |

`samples/demo-bom.csv` (15 lines, build_qty 100) is the bigger BOM case: red 8 → 2 in Sim.
