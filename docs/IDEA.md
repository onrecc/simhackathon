# BOM Risk Checker (DigiKey) — idea & plan

Upload a bill of materials, get back a risk report and a fixed BOM: every line checked against DigiKey,
every risk flagged red / yellow / green, and Claude-proposed substitutes with reasoning — approved by a human
before they're applied. Then keep watching the BOM on a schedule.

## Problems to catch (beyond "is it in stock")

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

## TODO

- [ ] Register DigiKey API app at developer.digikey.com (OAuth client id/secret; check sandbox access)
- [ ] Build the Sim workflow (Start input: BOM CSV text + build qty)
- [ ] DigiKey lookup block + caching (API is rate limited)
- [ ] Normalization prompt + substitute-reasoning prompt
- [ ] Red/yellow/green scoring
- [ ] Human-in-the-loop approval for swaps
- [ ] Weekly schedule trigger → Slack alert
- [ ] Demo script with `samples/demo-bom.csv`
