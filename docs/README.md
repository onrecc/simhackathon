# Iterative Hardware Design Agent (in Sim): design → review in one pipeline

> Proposed docs for the team. Nothing here is built or tested yet unless a line says so.
> Builds on Rene's BOM Risk Checker ([docs/IDEA.md](https://github.com/onrecc/simhackathon/blob/main/docs/IDEA.md)).
> [idea.md](idea.md) is that file with our additions, and all of Rene's original text is kept.

## Pitch (B2B: hardware teams and component engineers)

Claude can one-shot a simple board, but not a hard one. So our agent works through hardware design like an engineer, step by step, in **one pipeline**, and checks itself along the way. It turns a plain-text spec into requirements, then a block-diagram architecture. Next it picks real parts for each block from distributor data, and plain-code checks send failures back to Claude with the exact numbers until they pass. Then Rene's **BOM Risk Checker** runs as the **review stage** on the BOM the design produced. It flags supply, substitute, dirty-data and compliance/cost risks red, yellow or green. A person can **watch progress live** in a stage log and step in at three checkpoints: approve the architecture, approve the swaps, and final sign-off. Rejections at any checkpoint are saved as company rules, so the **surprise second case, a new spec through the same pipeline**, follows them without being told.

## The pipeline

```
Spec → Requirements → Architecture → [⏸ approve architecture] → Part selection
     → Code checks ⟲ revise loop → REVIEW (BOM Risk Checker: red/yellow/green)
     → [⏸ approve swaps] → Sign-off [⏸ final] → Rules saved → next spec
        (every stage writes to stage_log for live monitoring)
```

## How a run works today (built, `sim/hw-pipeline-v2`)

What one unattended run of **HW Design Pipeline v2 (CLI)** does, end to end:

```mermaid
flowchart TD
    R{"HW Agent router · 080196d8"} -- "bom_csv" --> BRS["BOM Review Stage · e3afa272"]
    R -- "spec_text" --> A

    subgraph V2["HW Design Pipeline v2 · 30dc880a"]
        A["Start: spec_text + build qty + min stock<br/>+ final_review (default false)"] --> FB["Feedback Prepass → Feedback Rule Writer<br/>→ Load company rules (company_rules table)"]
        FB --> Q["Requirements agent"]
        Q --> AR["Architecture agent"]
        AR --> C1{"Checkpoint 1<br/>unattended?"}
        C1 -- yes --> AUTO1["Auto-approve using rules"]
        C1 -- no --> H1["Pause for a human"]
        AUTO1 --> P["Parts agent"]
        H1 --> P
        P --> M{"Electrical code checks<br/>dropout, rail budget…"}
        M -- "fails, e.g. MCP1700 needs 3.75 V, battery gives 3.4 V" --> RV["Electrical auto-fix, then up to 2 Claude revisions<br/>(re-checked; rolled back if not better)"]
        RV --> M
        M -- "passes, e.g. TPS63802" --> BOM["Build BOM"]
        BOM --> IT["Interface & Traceability Check<br/>(signals / communications)"]
        IT --> TH["Power Budget Check (thermal)"]
        TH --> DK["Review Stage: live DigiKey lookup<br/>+ red / yellow / green score"]
        DK --> LOOP["Fix loop, up to 3 tries per red line:<br/>search substitutes → Claude picks → re-check"]
        LOOP --> C2["Checkpoint 2: keep swaps that came back green"]
        C2 --> S{"Sign-off decision"}
        S --> MR{"Needs Maya review?<br/>red left and final_review = true"}
        MR -- yes --> MY["Maya Review (human) → apply her decisions"]
        MR -- no --> FD["Final decision"]
        MY --> FD
        FD --> L["Collect lessons → Rule Writer<br/>→ save new rules to company_rules for the next run"]
    end
    L -.-> CR[("company_rules")] -.-> FB
    M -. "every step writes a row" .-> T[("stage_log table → live tracker")]
```

Every stage writes a row to the `stage_log` table; the live tracker reads it every 2 seconds. Rene's **BOM Review Stage** workflow is reached through the **HW Agent** router (`080196d8`, [`sim/hw-agent`](../sim/hw-agent/README.md)): `spec_text` runs v2, `bom_csv` runs the BOM Review Stage. The website ([verycoolproject.com](https://verycoolproject.com)) calls the router. *Updated Dec 9, 8 PM PT to match the live workflows synced in 106c4bb.*

## What it looks like (concept mockups)

**What the agent catches:** the planted power-supply mistake, before and after. The battery drops to 3.4 V, but the first chip needs 3.75 V, so the agent swaps to a buck-boost and re-checks.

![Before/after board](mockups/board-before-after.png)

**Monday-morning review:** Maya, the only hardware engineer at a small startup, starts a design on Friday at 5 PM. It runs unattended overnight, and on Monday she reviews only the 3 decisions that need her. Her rejections become company rules for the next board.

![Pipeline tracker concept](mockups/pipeline-tracker-desktop.png)

Interactive HTML: [`mockups/pipeline-tracker.html`](mockups/pipeline-tracker.html) · [`mockups/board-before-after.html`](mockups/board-before-after.html). Maya is an example user; part numbers, voltages and stock are from our real checks.

## How it meets the judging criteria

| Criterion | How we show it |
|---|---|
| (1) Did it finish? | One Sim execution runs every stage, from spec to sign-off. The `stage_log` shows each stage's status live, and it ends with an orderable BOM and a review doc. |
| (2) Did it catch problems? | Code checks, not Claude. Demo: an LDO is rejected because its dropout fails at a 3.4 V battery (below). The review stage adds red/yellow/green supply and risk flags. |
| (3) Did it learn and improve? | Checkpoint rejections become `company_rules` rows. Case B, a new spec, reads them at the start. We show the rule row and B's log line where the rule rejects a candidate. |
| (4) Would a manager sign off on productionizing? | Live progress log, three human checkpoints, every decision cited (distributor record or datasheet), deterministic checks, audit trail. Out of scope, stated openly: schematic and layout. |

## Demo flow

1. **Case A:** "Battery-powered 2-channel sEMG sensor board, 1S LiPo, BLE, 8 h runtime, under $25 BOM." Watch the stage log fill in.
2. **Checkpoint 1:** approve the architecture (LiPo → charger → regulator → MCU/BLE → sEMG AFE).
3. **Demo moment:** the agent picks MCP1700T-3302E/TT (3.3 V LDO). Per the [MCP1700 datasheet](https://datasheet.lcsc.com/datasheet/pdf/7067ca8d0a4a4d1c94e21bf9a7a6740b.pdf?productCode=C39051) Note 1, VIN ≥ (VR + 3.0%) + VDROPOUT, with max dropout 350 mV, so it needs **3.75 V > 3.4 V battery minimum, and fails.** The agent swaps in a buck-boost (TPS63020, 1.8–5.5 V in, [TI datasheet](https://www.ti.com/lit/ds/symlink/tps63020.pdf)), and the re-check passes. Even the low-dropout TPS7A20 (140–145 mV, [TI datasheet](https://datasheet.lcsc.com/datasheet/pdf/e9493c53ea71c523359aed2b3e8071a4.pdf?productCode=C2871641)) needs about 3.44 V, so the topology has to change.
4. **Review stage:** the generated BOM gets red/yellow/green risk flags and proposed substitutes.
5. **Checkpoint 2:** the manager rejects one swap with a reason, e.g. "no parts under 1k stock for a pilot build". It becomes a `company_rules` row.
6. **Checkpoint 3:** final sign-off.
7. **Surprise case B:** a new spec (e.g. USB-C powered sensor logger) runs through the same pipeline and applies A's rule unprompted.

Files: [HACKATHON.md](HACKATHON.md) (official brief and judging), [idea.md](idea.md), [PLAN.md](PLAN.md) (Sim blocks, tables, check formulas), [TASKS.md](TASKS.md) (people split, time box, cuts, risks).
