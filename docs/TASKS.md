# TASKS: split for up to 4 people, to 8:00 PM PT

> Proposed. Submission = Sim workspace link + team emails, due **8:00 PM PT**. Rehearsal starts 7:30.

## Split

| Person | Owns | Done when |
|---|---|---|
| **P1: Sim orchestration** | Start, stage sequence, Loops, 3 Human-in-the-loop checkpoints, Tables (`stage_log`, `design_runs`, `decisions`, `company_rules`) | A run goes spec → sign-off with stub data, checkpoints pause/resume, and `stage_log` fills in live |
| **P2: Checks (code)** | `Code Checks`, `Build BOM`, review-stage scoring (red/yellow/green), column mapping | Tested on the MCP1700 dropout case (fails at 3.4 V) and on Rene's `samples/demo-bom.csv` |
| **P3: Claude prompts** | Requirements, Architecture, Pick Part, review-stage alternates, Review Doc, Extract Rules (JSON schemas) | Valid JSON on the sEMG spec; picks only from candidates |
| **P4: Data + demo** | DigiKey signup attempt, LCSC cache, reference BOM corpus, specs A/B, slides, demo script | Cache loads in Sim; A/B specs written; demo rehearsed |

If there are only 2–3 people: merge P3 into P1, and P4 into P2.

## Time box

| Time (PT) | Milestone |
|---|---|
| 5:15–5:30 | Agree on scope; create the 4 Sim Tables; try the DigiKey signup |
| 5:30–6:15 | P1 skeleton: requirements → architecture → checkpoint 1; P2 code checks; P3 prompts |
| 6:15–6:50 | Part-selection loop + retry loop + `stage_log`; review stage on the generated BOM |
| 6:50–7:15 | Case A (sEMG) full run; manager rejects a swap at checkpoint 2 → rule saved |
| 7:15–7:30 | Case B (new spec, e.g. USB-C logger) through the same pipeline shows the rule applied unprompted |
| 7:30–7:50 | Rehearse demo, slides, show live stage log and audit trail |
| 7:50 | Submit (only with Raymond's explicit yes) |

## Cut if behind (in this order)
1. Weekly schedule trigger → Slack alert (from Rene's IDEA.md). Mention it as a roadmap item.
2. Review-stage extras: MOQ/price breaks, compliance (RoHS/ECCN), cost drift. Keep lifecycle, stock, exact-match.
3. Battery-life and logic-level checks. Keep dropout, lifecycle/stock, cost.
4. Checkpoint 1 (architecture approval). Keep swap approval and final sign-off.
5. Review doc by Claude → export the `decisions` table instead.
6. Live distributor calls → cached LCSC JSON only (say so on stage).
**Never cut:** the code check catching a real failure, the retry loop, the review stage on the generated BOM, one human checkpoint, rule saving, and case B obeying the rule.

## Risks
- **Claude access in Sim:** Sim's hosted Claude needed a paid plan when we tried earlier. Use the venue Claude credits / BYOK, or the repo's `src/claude.ts` path.
- **DigiKey API approval:** often immediate, but it can take longer. Fallbacks: Mouser Search API (instant after email verification; 30/min, 1,000/day), or the LCSC cache.
- **LCSC unofficial endpoint:** no key, but undocumented, and LCSC's API terms prohibit bulk capture. Cache only; cite LCSC.
- **Sim learning curve / Human in the loop:** pause/resume at checkpoints is untested by us. Test it early (before 6:15).
- **Long runs with pauses:** a checkpoint waits for a person. Keep demo checkpoints quick, and use async runs.
- **Dropout data:** distributor parametrics don't include dropout. Keep a small datasheet-cited `part_facts` list.
- **Scope creep:** schematic/layout generation is out of scope.
