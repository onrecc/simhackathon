# Wiring the BOM review stage into Sim

How our TypeScript tools run inside Sim. Workflow: **"BOM Review Stage"** (its own workflow, so Raymond's
"HW Design Pipeline" can call it with a **Workflow** block, and judges can also run it directly on a broken BOM).

## How our code gets into Sim

- Sim **Function blocks** run JavaScript in an isolated VM: built-in `fetch()`, **no imports / npm / `process`**,
  5 min timeout, inputs via `<block.field>`, secrets via `{{SECRET}}`, output via `return` → `<block.result>`.
- So `npm run build:sim` bundles `src/sim/entry.ts` (DigiKey client, BOM parser, scoring, fix-loop core) into one
  22 KiB IIFE (`sim/bomtools.js`, global `BOMTOOLS`) and writes paste-ready block code to `sim/blocks/*.js`
  (bundle + one call line). **Paste the whole file into the block.** Regenerate after any change in `src/`.
- Claude's judgement (which replacement is safe) runs in a Sim **Agent block** using the workspace's Anthropic BYOK key.
- Sim's isolate has no `URLSearchParams`/`Headers`/`Response` (found on the first live run), so the code only relies on `fetch`.
- `npm run test:sim` runs the exact block code in a `node:vm` sandbox exposing only `fetch` + `console` with references/secrets substituted and Claude
  standing in for the Agent block. Demo BOM @100 + rules R1/R2: red 8 → 2 (6 fixed, 4 normalized, 2 needs review), ~77 s.

## Secrets (Settings → Secrets, workspace scope)

`DIGIKEY_CLIENT_ID`, `DIGIKEY_CLIENT_SECRET` (used unquoted as `{{DIGIKEY_CLIENT_ID}}`), and `SIM_CACHE_KEY`
(a Sim workspace API key the blocks use to read/write the DigiKey cache table).

## DigiKey cache (persists across runs)

DigiKey allows ~1,000 calls/day and one run needs ~50, so Prepare and Recheck read and write Sim table
**`digikey_cache`** (`tbl_325050b709e04dfc828112ae093c84df`) per key over Sim's table API (`/api/v2/tables/{id}/query`
and `/rows/upsert`), with an in-memory layer in front. Columns: `key` (sha1 of the request, unique; same as the
local `.cache/digikey` file names, so the table can be seeded from them), `path`, `status`, `data` (json, slimmed to
the fields we read, ~11 KB), `at` (ms). TTL 24 h. Any cache error counts as a miss and never fails a run.
Finalize reports `summary.digikeyApiCalls` / `summary.cacheHits`. Local test: cold run 49 API calls, warm run 0.

## Blocks (names matter: the code references them)

| # | Block | Name (reference) | Config |
|---|---|---|---|
| 1 | Start | `start` | inputs `bom_csv` (string), `build_qty` (number) |
| 2 | Table → Query Rows | `loadrules` | table `company_rules`, filter `active = true` → `<loadrules.rows>` |
| 3 | Function (JS) | `prepare` | paste `sim/blocks/prepare.js` → lookup + score + normalize + candidates per red line |
| 4 | Loop (For Each) | `eachredline` | collection `<prepare.result.redLines>` |
| 4a | ↳ Agent | `pickpart` | model `claude-opus-5-5`; system: *"You are a senior hardware component engineer reviewing a production BOM. You only choose parts from the candidate list you are given."*; user: `<loop.currentItem.prompt>`; **no response format** (with one set, Sim drops `content` and `<pickpart.content>` stops resolving; the prompt already asks for JSON) |
| 4b | ↳ Function (JS) | `recheck` | paste `sim/blocks/recheck.js` → fresh DigiKey lookup + re-score of the pick |
| 5 | Function (JS) | `finalize` | paste `sim/blocks/finalize.js` → reads `<prepare.result>` + `<eachredline.results>` |
| 6 | Response | — | `<finalize.result>` |

**Output** (`<finalize.result>`): `status` (`signed_off` when no red lines remain, else `needs_review`), `summary`
(red before/after, fixed, normalized, needs_review), `fixedCsv` (orderable BOM with a note per change), `changes`
(from → to + Claude's reason), `needsReview` (what's left and why), `report` (full audit trail), `log`.

**Unattended:** no Human-in-the-loop blocks in this workflow. Company rules act as the reviewer (PLAN.md, Unattended mode).
To learn from a reviewer, insert a `company_rules` row; the next fresh run picks it up in `loadrules`.

**No rules table yet?** Replace `<loadrules.rows>` with `[]` in `prepare.js` and `recheck.js`.

## Other ways to connect tools (not used, for reference)

- **Custom tools** (Agent block tools): JS in an isolated VM, `fetch` OK, `{{SECRET}}` OK, no npm. Good for letting an
  agent call DigiKey itself; we keep the loop deterministic in Function blocks instead.
- **MCP**: Agent blocks can call remote Streamable-HTTP MCP servers. Would need us to host an MCP server: not worth it here.
- **API block**: plain HTTP calls; DigiKey's OAuth token call needs form-urlencoded, which the Function block handles.
