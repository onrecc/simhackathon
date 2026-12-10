# HW Agent (spec or BOM): the single entry point

Sim workflow `080196d8-2d56-4a2f-a24c-2531896de8d1` in Rene's Workspace, **deployed** (v2).
https://www.sim.ai/workspace/7b81b770-63cb-4230-81c5-0382ae73c9c1/w/080196d8-2d56-4a2f-a24c-2531896de8d1

One run, one workflow, either input:

| Input | Route | What runs |
|---|---|---|
| `spec_text` (design description) | `HW Design Pipeline v2` (`30dc880a`) as a child | requirements → architecture → parts → electrical / interface / power checks → BOM → DigiKey review + fix loop → sign-off → learned `company_rules` |
| `bom_csv` (BOM as CSV) | `BOM Review Stage` (`e3afa272`) as a child | DigiKey lookup + `company_rules` scoring → Claude picks fixes for red lines → re-check |

| `bom_csv` + `previous_bom_csv` (edited BOM + the one before) | same BOM review on the edited BOM, then **Diff BOM** (`functions/diff-bom.js`, per designator: added / removed / part_changed / line_changed, each joined with the DigiKey review of the new part) → **Change Review** (Claude, `claude-opus-5-5`) | `mode: "bom_change"`, plus `change_review: {verdict valid/invalid/needs_review, summary, changes[{designators, from, to, verdict, reason}], diff}` |

If both are given, the BOM wins. Neither: HTTP 400. Other Start fields (`build_qty`, `max_retries`, `unattended`,
`final_review` = **false** by default so runs never pause, `case_label`, `seed_regulator`, `min_stock`, `run_id`) go to v2.

**Reply:** the child's own reply (unwrapped from `{data,status,headers}`) plus `mode: "spec" | "bom"`. So spec runs keep v2's
fields (`signoff_status`, `bom_csv`, `risk_summary`, `still_red`, `swaps`, `regulator_attempts`, `new_rules`, `rules_used`) and
BOM runs keep the BOM Review Stage fields (`status`, `summary`, `fixedCsv`, `changes`, `needsReview`, `report`, `log`).

Edit: `sim workflows source get 080196d8-2d56-4a2f-a24c-2531896de8d1 --dir ./wf`, edit, `sim workflows source apply --dir ./wf --yes`, `sim workflows deploy 080196d8-2d56-4a2f-a24c-2531896de8d1`.

**Verified 2026-12-09 7:14–7:17 PM PT (draft):**
- BOM: `samples/cases/judge-bom.csv` @100 → `mode: bom`, 27 s, red 4 → 1 (3 fixed, 2 normalized), FT232RL `needs_review`, 0 DigiKey calls (28 cache hits).
- Spec: "Battery-powered BLE temperature and humidity logger, 1-year runtime on 2x AA" → `mode: spec`, 191 s, TPS63802DLAR buck-boost passes,
  C1 swapped, `needs_review` with 2 red, **both red only because DigiKey returned 429 "Daily Ratelimit exceeded"** (not a design problem).

**Change check verified 2026-12-09 7:41 PM PT (draft, 16 s, 0 DigiKey calls):** `samples/cases/judge-bom.csv` → `samples/cases/judge-bom-edited.csv`
(R1/R2 given CR0603-FX-1002ELF, C1 → KEMET C0603C104K5RACTU, **planted:** R3 given the capacitor MPN, J1 USB-C connector deleted) →
verdict `invalid`: R3 invalid (capacitor in a 100k resistor slot), J1 invalid (connector removed, not DNP), C1 and R1/R2 valid.
The DigiKey review alone only marked R3 yellow (duplicate MPN); Claude caught the part-type mismatch. Plain BOM path re-tested after: red 4 → 1, 30 s.
