# PLAN: Sim workflow for the design → review pipeline

> Proposed, not built yet. Companion to [idea.md](idea.md).

## Sim blocks, in order

| # | Block (type) | Name | Input → output | Stage log |
|---|---|---|---|---|
| 1 | **Start** (API trigger) | `Start` | `spec_text`, `build_qty`, `max_retries` (default 3), `unattended` (default **true**) | — |
| 2 | **Table** (Query Rows) | `Load Rules` | active `company_rules` → `<loadrules.rows>` | row: rules loaded |
| 3 | **Agent** (Claude, JSON schema) | `Requirements` | spec + rules → `requirements` | row: stage 1 |
| 4 | **Agent** (Claude, JSON schema) | `Architecture` | requirements → `architecture` (blocks + connections) | row: stage 2 |
| 5 | **Human in the loop** | `Checkpoint 1: Architecture` | pause; resume form: approve / push back + comments | row: verdict |
| 6 | **Loop** (For Each) | `Each Block` | iterates architecture blocks | — |
| 6.1 | **API** | `Lookup` | distributor lookup (DigiKey v4 if key; else LCSC unofficial endpoint) → candidates (stock, lifecycle, price, params, datasheet) | — |
| 6.2 | **Function** | `Cache Fallback` | if Lookup errors or is empty: read pasted cache JSON | — |
| 6.3 | **Agent** (Claude, JSON schema) | `Pick Part` | candidates + requirements + rules → `{mpn, reason, citations[]}`; must choose a returned MPN | — |
| 6.4 | **Function** | `Code Checks` | all checks below → `{pass, failures:[{rule, expected, actual, source}]}` | — |
| 6.5 | **Condition** | `Passes?` | fail and attempts < N → back to `Pick Part` with failure text; attempts = N → escalate to human | row: attempt, failures |
| 6.6 | **Table** (Upsert) | `Log Decision` | → `decisions` | — |
| 7 | **Function** | `Build BOM` | decisions → BOM CSV (refdes, qty, mpn, manufacturer, description) | row: stage 4 done |
| 8 | **Function** + **API** + **Agent** | `Review Stage` (BOM Risk Checker) | generated BOM → normalize lines → lookup per line → red/yellow/green score (Rene's table) → Claude proposes form-fit-function alternates with justification | row: stage 5, counts of red/yellow/green |
| 9 | **Human in the loop** | `Checkpoint 2: Swaps` | approve / reject each swap + reason | row: verdicts |
| 10 | **Agent** (Claude) | `Review Doc` | decisions + checks + review flags → design-review markdown, every decision cited | — |
| 11 | **Human in the loop** | `Checkpoint 3: Sign-off` | final approve / reject + comments | row: sign-off |
| 12 | **Agent** + **Function** | `Extract Rules` | rejections from checkpoints 1–3 → rule JSON; code validates schema | — |
| 13 | **Table** (Insert) | `Save Rules` | → `company_rules` | row: rules saved |
| 14 | **Response** | `Response` | `{bom_csv, risk_report, review_doc, signoff_status, stage_log, rules_used[]}` | — |

Each "row: …" is a **Table** (Insert Row) block writing to `stage_log`. Human in the loop blocks pause the run until the reviewer submits the resume form.

## Unattended mode: checkpoints auto-approve (decision, Rene, 5:35 PM PT)

Judges start a new case and walk away; the run must finish with nobody touching it (20+ min bar, see HACKATHON.md).
So every checkpoint is wrapped in a **Condition** on `unattended`:

- `unattended = true` (default, and what judges get): skip the Human in the loop block. **Active `company_rules` act as the reviewer:**
  - Checkpoint 1 (architecture): auto-approve if it violates no active rule with `scope = block_type` / `global`; otherwise send the violations back to `Architecture` as push-back (counts as a retry).
  - Checkpoint 2 (swaps): auto-accept a proposed swap only if the new part scores no red signal (`src/score.ts`, rules included); auto-reject the rest with the failing signal as the reason.
  - Checkpoint 3 (sign-off): auto-sign-off when the BOM has no red lines left; otherwise finish with status `needs_review` and the red list (the run still **finishes**).
  - Every auto decision writes a `stage_log` row with status `auto_approved` / `auto_rejected` and the rule or signal that decided it, so judges can see *why*.
- `unattended = false` (our own case A demo): the Human in the loop blocks run as planned, and rejections become new `company_rules`.
- If Sim's Human in the loop block supports a timeout, set it too, and on timeout take the unattended path. The Condition is the reliable switch either way.

## Tables (Sim Tables, workspace-scoped, persist across runs)

**stage_log** (live progress): `run_id`, `seq`, `stage` (requirements / architecture / checkpoint_1 / part_selection / code_checks / review / checkpoint_2 / signoff / rules), `status` (running / passed / failed / waiting_human / approved / pushed_back / auto_approved / auto_rejected), `summary` (what it decided), `failures_json`, `retries`, `timestamp`

**design_runs**: `run_id` (unique), `case_label` (A/B), `spec_text`, `requirements_json`, `architecture_json`, `status` (running / waiting_human / signed_off / rejected / failed), `rules_version`, `started_at`, `finished_at`

**decisions** (audit trail): `decision_id`, `run_id`, `stage`, `block_id`, `refdes`, `chosen_mpn`, `manufacturer`, `attempt`, `check_results_json` (rule, pass/fail, expected, actual), `reason`, `citations`, `source` (live API / cache), `reviewer_verdict`, `reviewer_reason`, `timestamp`

**company_rules**: `rule_id`, `scope` (global / part_class / block_type), `field` (stock, lifecycle, dielectric, topology…), `op` (gte, lte, eq, neq, in, not_in), `value`, `reason` (reviewer's words), `source_checkpoint`, `source_review_id`, `active`, `created_at`

## Code-check rules (Function block, plain code)

| Rule | Formula / condition | Fail when |
|---|---|---|
| Exact MPN match | normalize punctuation/case; `match == exact` | fuzzy or none (e.g. "Do Not Place" → SS34 diode) |
| Regulator dropout (LDO) | `V_in_min_required = V_out + V_dropout_max(at I_load)`; use the datasheet's definition if different (MCP1700: `V_R·1.03 + V_DO`) | `V_battery_min < V_in_min_required` |
| Regulator input range (buck/boost/buck-boost) | `V_in_min_part ≤ V_battery_min` and `V_battery_max ≤ V_in_max_part` | outside |
| Power budget | `I_rail_total = Σ I_block`; `P_total = Σ V_rail · I_rail / η` | `I_rail_total > I_rated` or `P_total > P_budget` |
| Battery life | `t_hours = Capacity_mAh · DoD / I_avg_mA` (DoD e.g. 0.8) | `< t_required` |
| Current vs. ratings | `I_load ≤ I_rated · derate` (e.g. 0.8) | exceeded |
| Logic levels | driver `V_OH_min ≥ receiver V_IH_min`; driver `V_OL_max ≤ receiver V_IL_max` | violated |
| Passive sanity | same value; voltage rating ≥ 1.5–2× operating; no dielectric downgrade (C0G > X7R > X5R > Y5V); tolerance ≤ original; same footprint | violated |
| Cost | `Σ unit_price(qty_break) · qty_per_board · build_qty` | `> cost_target` |
| Lifecycle | Active ok; NRND warning; Obsolete / LTB / stop_product fail | obsolete-class |
| Stock depth | Rene's table: red `stock < required`, yellow `< 3× required`, green `≥ 3× required` | red |
| Company rules | each active row is an extra predicate | violated |

**Review stage scoring:** Rene's red/yellow/green table in IDEA.md, unchanged (lifecycle, stock, lead time, sources, data quality, compliance).

## Fallback if API keys fail
Paste the cached LCSC lookup JSON into `Cache Fallback`, labeled "cached LCSC snapshot". Dropout and other datasheet-only facts go in a small `part_facts` list with datasheet URLs, because LCSC parametrics didn't include dropout for the LDOs we checked.
