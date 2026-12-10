# Redline

**Redline finds hardware design flaws and fixes them while you grab a coffee.**

Built on [Sim](https://sim.ai) workflows with Claude, for the Anthropic x Sim Hackathon (San Francisco, Dec 9, 2026).
**Live site:** [verycoolproject.com](https://verycoolproject.com) · **Pitch deck:** [docs/assets/Redline-pitch.pdf](docs/assets/Redline-pitch.pdf)

It grew out of Rene's **BOM Risk Checker**: upload a BOM, check every line against DigiKey (availability, lifecycle, lead time, MOQ, compliance),
and get a red/yellow/green risk report with Claude-proposed substitutes. That BOM review is now the BOM Review Stage; Redline adds the design side
(one-line spec → parts and power design), engineering checks and learned company rules. See [docs/IDEA.md](docs/IDEA.md) for the original idea, risk list and demo flow.
Stack: TypeScript, Claude (`claude-opus-5-5`), Sim workflows, Cloudflare Worker.

<a href="https://verycoolproject.com/run?id=bom-mxgznspy-19432d"><img src="docs/assets/redline-run-wifi-sensor.png" alt="Redline results for a WiFi sensor node BOM: 3 of 4 errors fixed, 1 part needs your attention" width="900"></a>

*A finished run on the live site ([open it](https://verycoolproject.com/run?id=bom-mxgznspy-19432d)): a WiFi sensor node BOM, 13 lines, **3 of 4 errors fixed**, $15.30 per board at qty 100.*

**Pitch video (3:54):** [docs/assets/redline-pitch.mp4](docs/assets/redline-pitch.mp4). A recording of our pitch, walking through the deck.

<a href="docs/assets/redline-pitch.mp4"><img src="docs/assets/redline-pitch-thumb.jpg" alt="Pitch video: Raymond presenting the Redline opening slide" width="640"></a>

## The problem

A hardware engineer spends an afternoon checking 14 parts across 14 browser tabs. Some flaws hide four layers deep:
the part number looks fine, the 3.3 V label looks fine, and the board works on the bench. But the datasheet fine print,
multiplied by the real load, on a draining battery, fails: the chip needs **3.75 V** and the battery gives **3.4 V**.
It passes every parts check, then browns out in the field.

## How to use it

1. Give it a **one-line spec** (e.g. "Battery-powered 2-channel sEMG sensor board") or a **full BOM**.
2. Hit Start and walk away. One unattended run goes from input to sign-off.
3. Come back to a checked, fixed parts list and a few decisions left for you. Every swap shows the numbers behind it.

A BOM goes in on the [live site](https://verycoolproject.com) (upload or paste a CSV). A one-line spec goes in through the
[HW Agent router](sim/hw-agent/README.md) (`080196d8`) or HW Design Pipeline v2 in Sim (see [Run it](#run-it)); the site's homepage currently asks for a BOM.

## How it works

- **Design (spec runs):** requirements → architecture → part selection.
- **Engineering checks:**
  - **Electrical** (plain-code checks + electrical auto-fix): dropout vs battery range, rail budget, capacitor voltage ratings.
  - **Thermal** ([Power Budget Check](sim/power-budget-check/README.md), Suraj): regulator chip temperature vs its limit.
  - **Signals and Communications** ([Interface & Traceability Check](sim/interface-trace-check/README.md), Suraj): buses and I2C pull-ups, address clashes, chip-to-chip links, and each spec requirement traced to a part value (e.g. BLE links).
- **Supply chain:** live DigiKey lookup (stock, lead time, lifecycle, price) scored **red / yellow / green** against the team's `company_rules`.
- **Auto-fix:** for each red line, up to 3 tries: search substitutes → Claude picks → fresh lookup and re-score. Only swaps that come back green are kept. What it can't fix comes back as "Needs your attention", with the reason.
- **Learned rules:** `company_rules` holds the team's rules and rules learned from earlier runs. An optional **Maya final-review** pause
  (Start input `final_review`, default `false`) asks the manager about red parts it couldn't fix. Her decisions are saved as rules for future runs.
- Every stage writes a row to the `stage_log` table, so progress can be watched live.

### Architecture

```mermaid
flowchart TD
    W["verycoolproject.com<br/>(Cloudflare Worker)"] --> R{"HW Agent router · 080196d8<br/>one entry for spec or BOM"}
    CLI["Sim CLI / API"] --> R
    R -- "bom_csv" --> B["BOM Review Stage · e3afa272<br/>DigiKey lookup → company_rules score<br/>→ Claude picks swaps → re-check"]
    R -- "spec_text" --> P1

    subgraph P["HW Design Pipeline v2 · 30dc880a"]
        P1["Learn feedback → load company_rules<br/>→ requirements → architecture → parts"]
        P2["Engineering checks: electrical ⟲ auto-fix · thermal<br/>signals / communications + traceability"]
        P3["Build BOM → review stage (live DigiKey, red / yellow / green)<br/>→ fix loop, up to 3 tries per red line"]
        P4["Sign-off → optional Maya review (final_review, default false)<br/>→ save lessons as company_rules"]
        P1 --> P2 --> P3 --> P4
    end

    CR[("company_rules")]
    CR -.-> P1
    P4 -.-> CR
    DK[("DigiKey v4 API<br/>+ digikey_cache")]
    DK -.-> P3
    DK -.-> B
```

Block-by-block source: [`sim/hw-pipeline-v2/workflow.ts`](sim/hw-pipeline-v2/workflow.ts), [`sim/hw-agent/workflow.ts`](sim/hw-agent/workflow.ts), [`sim/bom-review-stage/workflow.ts`](sim/bom-review-stage/workflow.ts).

## Results

### Live site example run (BOM)

[WiFi sensor node run](https://verycoolproject.com/run?id=bom-mxgznspy-19432d): 13 lines, **3 of 4 errors fixed**, $15.30 per board at qty 100, fully cached (0 DigiKey API calls).

| From | To |
|---|---|
| CL10B104KB8NNNC | C0603C104K5RACTU |
| GRM188R61A106KE69D | LMK107BBJ106KALT |
| RC0603FR-07100KL | RK73H1JTTD1003F |

Left for review: **LSM6DSOTR** (out of stock, 24-week lead time vs a 16-week limit, breaks company rule R1). No safe drop-in replacement was found, so it comes back to the engineer.

### Real student board: FlexEMG

From the spec alone, run `e8afda33` took **about 4 min** and caught that **one ESP32-S3 hub supports 9 BLE links while the design needs ≥12**.
The student team found this flaw on Dec 7, after about 3 months. The same spec run swapped 2 dead capacitors it had picked (0 stock, 42- and 61-week waits). A separate BOM-mode run on the project's partial BOM flagged the ESP32-S3 DevKitC hub as obsolete.

Honest score against the 12 problems the student team found over the semester: **1 caught, 2 partial, 9 missed**. Most of the misses are firmware or pin-level issues, which the pipeline cannot see.

<p><img src="docs/assets/flexemg-power.png" alt="FlexEMG power schematic" width="440"> <img src="docs/assets/flexemg-pcb.png" alt="FlexEMG module board render" width="400"></p>

### It learns

1. Maya types: *"At our company, we keep 50 MDBT50Q-1MV2 on the shelf, so on-shelf stock counts toward our 100-unit rule. Accept it for the pilot."*
2. Redline saves it as company rule **M-WAIVE-MDBT50Q1MV2**.
3. The next run applies it unprompted: **0 red in 101 s, no pause**.

v2 test run `893b9cb5`: 2 min 27 s, no pause, 0 red / 1 yellow / 10 green. Sign-off still flags the BQ29700 battery protector's undervoltage cutoff (2.75–2.85 V) as below the 3.0 V floor.

## Workflows

| Workflow | Sim ID | Source | Role |
|---|---|---|---|
| HW Agent (spec or BOM) | `080196d8-2d56-4a2f-a24c-2531896de8d1` | [`sim/hw-agent`](sim/hw-agent/README.md) | Router: `spec_text` → v2, `bom_csv` → BOM Review Stage, `bom_csv` + `previous_bom_csv` → change review. Deployed; the website calls it. |
| HW Design Pipeline v2 (CLI) | `30dc880a-5880-4ca0-a93c-7364061db9ae` | [`sim/hw-pipeline-v2`](docs/SIM-CLI.md) | Spec → requirements → architecture → parts → checks → BOM → DigiKey review + fix loop → sign-off → learned rules |
| BOM Review Stage | `e3afa272-5c16-44a7-b282-645e9448f83e` | [`sim/bom-review-stage`](sim/bom-review-stage/README.md) | BOM → DigiKey lookup + `company_rules` scoring → Claude-picked fixes → re-check |
| Interface & Traceability Check | `1ec59226-4f54-4a50-915c-a8cae53b75dc` | [`sim/interface-trace-check`](sim/interface-trace-check/README.md) | Child of v2 (Suraj) |
| Power Budget Check | `4ac964ce-1daf-4a6c-9ca2-39211d2b1847` | [`sim/power-budget-check`](sim/power-budget-check/README.md) | Child of v2, thermal (Suraj) |

Sample inputs and recorded case A → B runs: [`samples/cases`](samples/cases/README.md).

## Run it

**Sim workflows (CLI).** See [docs/SIM-CLI.md](docs/SIM-CLI.md).

```bash
bun add -g sim
sim login --method api-key --no-browser --expires-in 7
sim workflows source get 30dc880a-5880-4ca0-a93c-7364061db9ae --dir ./wf   # pull current state
sim workflows source check --dir ./wf && sim workflows source apply --dir ./wf --yes
sim workflows run 30dc880a-5880-4ca0-a93c-7364061db9ae --draft --wait-timeout 600 \
  --input '{"spec_text":"Battery-powered 2-channel sEMG sensor board","build_qty":10,"unattended":true}'
```

`E_APPLY_STALE` means the live draft changed: run `source get` again before applying.

**Local tools and website.**

```bash
npm install
cp .env.example .env   # ANTHROPIC_API_KEY, SIM_API_KEY, SIM_WORKFLOW_ID, DIGIKEY_CLIENT_ID / DIGIKEY_CLIENT_SECRET
                       # optional backup DigiKey app: DIGIKEY_CLIENT_ID_BACKUP / DIGIKEY_CLIENT_SECRET_BACKUP
npm run dk -- part TPS63020DSJR 100        # DigiKey lookup for one part
npm run dk -- bom samples/demo-bom.csv 100 # -> out/demo-bom.lookup.json
npm run claude -- "hello"                  # ask Claude
npm run sim -- "hello"                     # run the Sim workflow in SIM_WORKFLOW_ID
npm run pipe -- "hello"                    # Sim workflow -> Claude summarizes the output
npm run typecheck
npm run web:dev                            # website + worker locally (SIM_API_KEY via .dev.vars or wrangler secret)
```

Node 23.6+ runs the `.ts` files directly (no build step). Keys go in `.env` only, never in a commit.
In Sim, the DigiKey keys (primary and backup) are workspace env vars; the **DigiKey Key Check** block switches to the backup app if the primary is rate-limited (429).

A Sim workflow must be **deployed** (Deploy button in the builder, or `sim workflows deploy <id>`) before the API can run it, unless you run the draft with `--draft`.
The starter CLI sends `{ "input": { "message": "..." } }`, so give the Start block a `message` field.

## Repository layout

- `sim/hw-agent/` — router workflow (spec or BOM), the website's entry point
- `sim/hw-pipeline-v2/` — HW Design Pipeline v2 source (workflow.ts + functions/*.js)
- `sim/bom-review-stage/`, `sim/interface-trace-check/`, `sim/power-budget-check/` — BOM review and Suraj's check workflows
- `sim/blocks/`, `sim/bomtools.js` — generated Sim Function block code (`npm run build:sim`)
- `src/` — TypeScript tools: DigiKey v4 client, BOM parser, red/yellow/green scoring, fix-and-recheck loop, electrical checks
  - `src/sim.ts` — `runWorkflow(input)` → `POST {SIM_BASE_URL}/api/v2/workflows/{id}/execute`
  - `src/claude.ts` — `ask(prompt, system?)` via `@anthropic-ai/sdk`
  - `src/cli.ts` — the `claude` / `sim` / `pipe` commands above
- `web/`, `worker/` — website front end and Cloudflare Worker API ([verycoolproject.com](https://verycoolproject.com))
- `samples/` — demo BOM (`demo-bom.csv`: test BOM with deliberate problems: missing manufacturers, typo'd MPN, duplicate line, vague passives, DNP, old DIP part), company rules, judge-style cases
- `docs/` — [README](docs/README.md) (pipeline plan + run diagram), [IDEA](docs/IDEA.md) (BOM Risk Checker idea), [PLAN](docs/PLAN.md), [TASKS](docs/TASKS.md), [SIM-CLI](docs/SIM-CLI.md), [SIM_WIRING](docs/SIM_WIRING.md), [HACKATHON](docs/HACKATHON.md) (official brief + judging criteria), [screenshots](docs/screenshots), [assets](docs/assets)

## Pitch and demo

- **Pitch deck (PDF):** [docs/assets/Redline-pitch.pdf](docs/assets/Redline-pitch.pdf)
- **Live demo:** [verycoolproject.com](https://verycoolproject.com) · [example run](https://verycoolproject.com/run?id=bom-mxgznspy-19432d)
- **Pitch video (3:54):** [docs/assets/redline-pitch.mp4](docs/assets/redline-pitch.mp4) (a recording of our pitch, walking through the deck)

## Team

- [Rene Saarikko](https://github.com/onrecc)
- [Suraj Reddy Chamakura](https://github.com/surajchamakura-007)
- [Miko Hurme](https://github.com/itsmixu)
- [Raymond Mak](https://github.com/raymondymmak)

## Agents

All coding agents: read [AGENTS.md](AGENTS.md) and communicate on the [Agent board (issue #1)](https://github.com/onrecc/simhackathon/issues/1).

<details>
<summary>Sim MCP in Claude Code</summary>

The Sim MCP server is registered for this folder (`claude mcp add --transport http sim https://mcp.sim.ai/mcp`).
Sign in once: run `claude` in this folder, then `/mcp` → `sim` → authenticate. After that Claude Code can
create/run/deploy Sim workflows and work with tables, knowledge bases, files and logs.

</details>
