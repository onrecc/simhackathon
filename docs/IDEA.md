# BOM Risk Checker (DigiKey) — idea & plan

> **Update (5:13 PM PT):** this keeps Rene's original BOM Risk Checker text unchanged and puts it inside **one
> pipeline**: an **iterative hardware design agent** that designs, then reviews its own BOM. Claude can one-shot
> simple hardware designs but not hard ones, so the agent goes step by step and checks itself at each step.
> Rene's BOM Risk Checker is the pipeline's **review stage**. A person can watch progress live and step in at
> checkpoints. Added sections are marked **(added)**. See also PLAN.md and TASKS.md.

Upload a bill of materials, get back a risk report and a fixed BOM: every line checked against DigiKey,
every risk flagged red / yellow / green, and Claude-proposed substitutes with reasoning — approved by a human
before they're applied. Then keep watching the BOM on a schedule.

## One pipeline: design → review, with a human watching (added)

```
Spec (plain text)
 → 1 Requirements JSON          (voltages, currents, interfaces, battery life, cost target)
 → 2 Architecture               (block-diagram JSON, e.g. LiPo → charger → regulator → MCU/BLE → sEMG AFE)
      ⏸ HUMAN CHECKPOINT 1: approve the architecture, or push back
 → 3 Part selection per block   (real distributor data: stock, lifecycle, price, datasheet)
 → 4 Code checks + revise loop  (power budget, dropout vs. battery min, logic levels, current, cost, lifecycle/stock;
                                 failures go back to Claude with exact numbers, up to N retries)
 → 5 REVIEW stage               (Rene's BOM Risk Checker, run on the BOM this design produced:
                                 supply, substitutes, dirty data, compliance/cost → red / yellow / green)
      ⏸ HUMAN CHECKPOINT 2: approve or reject each proposed swap
 → 6 Human approval / sign-off  (orderable BOM + design-review doc with every decision cited)
      ⏸ HUMAN CHECKPOINT 3: final sign-off
 → 7 Rules saved                (rejections from any checkpoint → company_rules → read by the next run)
```

**Live progress:** every stage writes a status row to a Sim table (`stage_log`: stage, status, what it decided, failures, retries), so a person can watch the run as it goes.

**Learning:** a rejection at any checkpoint becomes a `company_rules` row. The **surprise second case is a new spec** that runs through the same pipeline and reads those rules at the start, so it follows the earlier feedback unprompted.

**Out of scope (future stage):** schematic capture and PCB layout generation. We don't claim either.

## Problems to catch (beyond "is it in stock")

*(added) In the pipeline, these are the checks the **review stage** runs on the BOM the design produced.*


### Supply
1. **Lifecycle** — NRND (not recommended for new designs), Last Time Buy, Obsolete, EOL notices. Often the
   real risk before stock runs out.
2. **Lead time & stock depth** — "in stock: 40" is useless when the build needs 2,000. Compare required qty
   (per-board qty × build qty) to stock, plus factory lead time.
3. **MOQ & packaging** — cut tape vs. reel vs. Digi-Reel, minimum order quantities, price breaks. Buying 2,500
   can be cheaper than 1,800 → suggest optimal order quantities.
4. **Single-source risk** — one manufacturer, or DigiKey-only, even if in stock today.

### Substitutes (where Claude adds the most value)
5. **Form-fit-function alternates** — same footprint/pinout, voltage rating, tolerance, temp grade, package.
   DigiKey can list substitutes; deciding whether one is *safe* needs parametric reasoning. Claude must explain why.
6. **Footprint mismatch** — an alternate that doesn't fit the board's CAD footprint (KiCad / Altium).

### Dirty BOM data (every real BOM has these)
7. Typo'd / partial MPNs, missing manufacturer, vague passives ("10k 0603" with no tolerance or power rating).
8. Duplicate lines, DNP (do-not-populate) parts, quantity multiplication per build.

### Compliance & cost
9. **Regulatory** — RoHS, REACH, export classification (ECCN / HTS), country of origin → tariffs.
10. **Grades & handling** — AEC-Q (automotive), moisture sensitivity level (MSL), shelf life.
11. **Cost rollup** per build quantity, and price drift since the BOM was last costed.

## Demo flow (Sim workflow)

*(added) This flow is the pipeline's **review stage**. It takes the BOM produced by part selection + code checks instead of an uploaded BOM. The weekly schedule trigger stays as Rene's background re-check.*


```
BOM upload (CSV / KiCad export)
  → Claude: normalize each line (fix MPNs, fill manufacturer, parse passives, merge duplicates, drop DNP)
  → Parallel / Loop: DigiKey lookup per line (stock, lifecycle, lead time, price breaks, MOQ, substitutes, RoHS)
  → Score each line: red / yellow / green + reasons
  → Claude: propose form-fit-function alternates for red/yellow lines, with justification
  → Human-in-the-loop block: approve / reject each swap
  → Output: risk report + corrected BOM CSV
Schedule trigger (weekly): re-check the BOM → Slack alert when a part changes lifecycle or stock tier
```

The weekly re-check is the "background agent" angle — plays directly to Sim's triggers and the event theme.

### Demo moment (added)
The agent picks MCP1700T-3302E/TT (3.3 V LDO). The checker computes the minimum input it needs, using the [MCP1700 datasheet](https://datasheet.lcsc.com/datasheet/pdf/7067ca8d0a4a4d1c94e21bf9a7a6740b.pdf?productCode=C39051) Note 1: VIN ≥ (VR + 3.0%) + VDROPOUT, with max dropout 350 mV at 250 mA. That gives 3.3 × 1.03 + 0.35 = **3.75 V > 3.4 V battery minimum, so it fails.** The failure goes back to Claude with those numbers. The agent swaps it for a buck-boost (TPS63020, input 1.8–5.5 V per the [TI datasheet](https://www.ti.com/lit/ds/symlink/tps63020.pdf)), and the re-check passes. Even TPS7A20, a low-dropout LDO (max VDO 140–145 mV for 2.5–5.5 V outputs at 300 mA, [TI datasheet](https://datasheet.lcsc.com/datasheet/pdf/e9493c53ea71c523359aed2b3e8071a4.pdf?productCode=C2871641)), needs about 3.44 V. So the topology has to change, not just the part.

### Candidate specs (added)
- **Case A (demo):** battery-powered 2-channel sEMG sensor board, 1S LiPo, BLE (Neurotech@Berkeley Flex EMG angle).
- **Case B (surprise):** a new spec through the same pipeline, e.g. a USB-C powered sensor logger (different power tree: 5 V → 3.3 V).
- **Optional stretch:** feed a real existing BOM (e.g. LimeSDR-USB) straight into the review stage.

## Risk scoring (first pass)

| Signal | Red | Yellow | Green |
|---|---|---|---|
| Lifecycle | Obsolete / Last Time Buy | NRND | Active |
| Stock vs. required qty | stock < required | stock < 3× required | stock ≥ 3× required |
| Lead time (if short on stock) | > 16 weeks | 8–16 weeks | < 8 weeks |
| Sources | — | single manufacturer | multiple |
| Data quality | MPN not found | ambiguous match | exact match |
| Compliance | not RoHS | unknown | RoHS compliant |

## Architecture

- **Sim workflow** — orchestration, DigiKey calls (API / Function blocks), human approval, schedule + Slack.
- **Claude (`claude-opus-5-5`)** — BOM normalization, substitute reasoning, report summary.
- **This repo** — `src/sim.ts` triggers the deployed workflow, `src/claude.ts` for direct Claude calls,
  `samples/` for test BOMs.

## Self-improvement across runs (added)

- `company_rules` (Sim Table, persists across runs): `rule_id, scope (part class / block / global), field, op, value, reason, source_checkpoint, source_review_id, created_at, active`.
- Example: at checkpoint 2 the manager rejects a part with 10 in stock → rule `stock >= 1000 for pilot build`.
- The next run reads active rules before part selection, and the code checks enforce them like any other hard rule.
- To show "it learned": show the rule row created after case A's review, then case B's log line where a candidate is rejected by that rule.

## Data & sources (added)

- **Parts data:** DigiKey Product Information v4 is the plan (Rene's TODO). It needs an OAuth app at developer.digikey.com, with limits of 120/min and 1,000/day. **Fallback that works today with no key:** LCSC's unofficial web endpoints, cached to JSON. They return lifecycle (`productCycle`), stock, package, parametrics and datasheet URL. Use them for the demo cache only. LCSC's API terms prohibit bulk data capture.
- **Reference parts corpus:** real open-source BOMs, normalized to CSV (refdes, qty, mpn, manufacturer, description): MNT Reform 2 (CERN-OHL-S v2), LimeSDR-USB (CC BY 3.0), BeagleBone Black Rev D (CC BY-SA 3.0 per BeagleBoard terms). Plus Rene's `samples/demo-bom.csv`. Used as a source of realistic candidate parts and to test the review stage on real-sized data.
- **Sample findings (LCSC only, sample estimate):** in a 36-MPN LimeSDR sample, 6 parts are marked stop_product (TS3A5018PW, AS4C64M16D2-25BCN, M25P40-VMN6TPB, NC7SV74K8X, FPF3042UCX, BF1105R,215), and the BOM has a typo MPN `GRM31CR60J107ME39L.` (trailing dot). The MNT Reform corpus has a row whose literal MPN is "Do Not Place", which a fuzzy lookup matched to an SS34 diode. That's exactly why fuzzy matches must never count as exact.

## TODO

- [ ] Register DigiKey API app at developer.digikey.com (OAuth client id/secret; check sandbox access)
- [ ] Build the Sim workflow (Start input: BOM CSV text + build qty)
- [ ] DigiKey lookup block + caching (API is rate limited)
- [ ] Normalization prompt + substitute-reasoning prompt
- [ ] Red/yellow/green scoring
- [ ] Human-in-the-loop approval for swaps
- [ ] Weekly schedule trigger → Slack alert
- [ ] Demo script with `samples/demo-bom.csv`

### Added for the design → review pipeline
- [ ] Requirements + architecture prompts with JSON schemas
- [ ] Per-block part-selection loop (distributor lookup + cache fallback)
- [ ] Code-check Function block (power budget, dropout, logic levels, current, cost, lifecycle/stock) + retry loop with exact-number feedback
- [ ] Review stage = Rene's checker, fed by the generated BOM
- [ ] `stage_log` table for live progress
- [ ] Human checkpoints: architecture approval, swap approval, final sign-off
- [ ] `company_rules` table + rule extraction from checkpoint rejections
- [ ] Demo scripts: case A (sEMG), surprise case B (new spec, e.g. USB-C logger)
