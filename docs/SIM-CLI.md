# Sim CLI build: HW Design Pipeline v2 (CLI)

Workflow: https://www.sim.ai/workspace/7b81b770-63cb-4230-81c5-0382ae73c9c1/w/30dc880a-5880-4ca0-a93c-7364061db9ae
Built entirely from the CLI ("workflows as code"); source in `sim/hw-pipeline-v2/` (workflow.ts + functions/*.js). Not deployed: runs use `--draft`.

## Setup
```bash
bun add -g sim                      # CLI 2.3.9, needs Node >= 22.18
sim login --method api-key --no-browser --expires-in 7   # approve the pairing URL in a signed-in browser
sim whoami                          # Rene's Workspace
```

## Edit / apply / run
```bash
sim workflows source get 30dc880a-5880-4ca0-a93c-7364061db9ae --dir ./wf   # pull current state
# edit wf/workflow.ts + wf/functions/*.js
sim workflows source check --dir ./wf && sim workflows source apply --dir ./wf --yes
sim workflows run 30dc880a-5880-4ca0-a93c-7364061db9ae --draft --wait-timeout 600 \
  --input '{"spec_text":"Battery-powered 2-channel sEMG sensor board","build_qty":10,"max_retries":3,"unattended":true,"case_label":"A","seed_regulator":"MCP1700T-3302E/TT"}'
sim tables rows list stage_log --limit 0        # live progress
```

## Pipeline (unattended = true by default)
Start (spec_text, build_qty, max_retries=3, unattended=true, case_label, seed_regulator) → Init Run → Load Rules (company_rules, active) → Requirements Agent (claude-opus-5-5, JSON schema) → Architecture Agent → Checkpoint 1 (rules gate; Condition: auto → log auto_approved/auto_rejected, else Human in the loop) → Parts Agent (picks MPNs; ranked regulator candidates from a cached datasheet catalog) → Code Checks (plain JS: LDO dropout `Vout*1.03+Vdo` / `Vout+Vdo` vs requirements' vin_min, buck-boost input range, 80% current derating, block_type rules; tries up to max_retries candidates) → Checks Pass? → else Revise Agent → Code Checks Retry → Build BOM → Log Decision (decisions) → Review Stage (live DigiKey v4 productdetails per line + port of src/score.ts incl. company rules) → Checkpoint 2 Swaps (regulator alternates must pass code checks AND have no red signal) → Condition/Human → Checkpoint 3 (Condition/Human) → Signoff Decision (signed_off if 0 red, else needs_review) → Extract Rules → Save Rules (loop → company_rules) → Save Run (design_runs) → Response. Every stage writes a stage_log row.

`seed_regulator` plants a part from the case input (e.g. MCP1700T-3302E/TT); it is checked first.

## Real vs cached
- Real: Claude agents (BYOK), live DigiKey lookups (workspace env DIGIKEY_CLIENT_ID/SECRET), all code checks and scoring, Sim tables.
- Cached: regulator datasheet facts (6 parts, datasheet URLs in code); DigiKey snapshot for TPS63020DSJR (0 stock / 26 w) used only if the live lookup fails.
- Not yet: alternate-part search for non-regulator red lines (left as needs_review); Human-in-the-loop branches built but not exercised; Revise Agent path built but not hit in the final run.

## Last verified run (2026-12-09 6:04 PM PT, run v2-20261210020424, 84 s, no human touch)
rules (3 active, incl. learned L-LDO-DROPOUT) → requirements 3.4–4.2 V → architecture buck-boost → checkpoint_1 auto_approved → code_checks: MCP1700 FAIL (needs 3.75 V vs 3.4 V; also violates L-LDO-DROPOUT), TPS63802DLAR PASS → review 5 red / 7 green (12/12 live DigiKey) → checkpoint_2 auto_rejected (no alternates for non-regulator lines) → signoff needs_review.
