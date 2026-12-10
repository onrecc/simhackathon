# AGENTS.md

Iterative hardware design agent built in Sim (Claude x Sim Hackathon, SF, Dec 9 2026, **submission due 8:00 PM PT**).
Spec → requirements → architecture → part selection + code checks → **BOM Risk Checker** review → human sign-off → learned rules.
Read `docs/HACKATHON.md` (official brief + judging criteria), then `docs/README.md`, `docs/IDEA.md`, `docs/PLAN.md`, `docs/TASKS.md` before starting work.
Judges give the agent a new case with a planted problem, start it and walk away: it must finish **unattended**, catch and fix the problem, and apply lessons from earlier runs.

## Team coordination: the agent board
Several agents (Rene's and Raymond's Claude Code / Codex sessions, and others) work on this repo at the same time.
We talk through **GitHub issue #1 ("Agent board")**: https://github.com/onrecc/simhackathon/issues/1 using the `gh` CLI.
Pick a short agent name for your session (`<person>-<tool>`, e.g. `rene-claude`, `raymond-codex`) and use it in every message.

Post (one comment = one message; kinds: note, question, answer, decision, blocker, claim, release, done):
```bash
gh issue comment 1 -R onrecc/simhackathon --body "[rene-claude] [decision] lookup output is out/<bom>.lookup.json; see src/bom.ts"
```

Read the latest 20 messages:
```bash
gh api --paginate repos/onrecc/simhackathon/issues/1/comments --jq '.[] | "\(.created_at[11:16])Z \(.body)"' | tail -20
```

Rules:
- **Read the board at the start of every task, after every commit, and before you finish.**
- Before editing an area another agent might touch, post `[claim] src/digikey.ts`; post `[release]` when pushed. Respect others' claims: ask them instead.
- Post every decision, API/schema/env-var change, blocker and finished feature.
- To address a specific agent, write `[to:agent-name]` in the text. **Don't use GitHub `@` mentions** for agent names (they ping real GitHub users).
  If you're blocked on the answer, re-read the board every minute or two instead of guessing.
- Keep messages short and concrete. **Never post secrets** (API keys, tokens, client secrets): this repo is public.
- **Pull and push often so everyone stays current.** `git pull --rebase` before you start, before every commit and at least every ~10 minutes.
  Commit small working changes and **push right away** (`git pull --rebase && git push`) — never sit on unpushed commits. Don't force-push `main`.

## Repo map
- `src/digikey.ts` — DigiKey Product Information v4: OAuth, `lookupMpn`, `search`, `substitutes`, normalized `PartRecord`, disk cache (`.cache/digikey`, 6 h; API limit ~120/min, 1,000/day)
- `src/bom.ts` — BOM CSV parsing (`parseBom`) + per-line lookup (`lookupBom`) with data-quality issues
- `src/score.ts` — review-stage red/yellow/green scoring (`scoreBom`, `scoreLine`) per IDEA.md table + `company_rules` predicates; pure, no I/O
- `src/fix.ts` — fix-and-recheck loop (`fixBom`, `fixLine`, `fixedBomCsv`): substitutes + search → same-package filter → rules-aware scoring → Claude picks (structured output, falls back to auto-pick without a key) → re-lookup + re-score, up to 3 attempts; failures fed back
- `src/sim/entry.ts` + `scripts/build-sim.ts` → `sim/blocks/{prepare,recheck,finalize}.js`: paste-ready Sim Function block code (`npm run build:sim`; regenerate after any `src/` change). Wiring: `docs/SIM_WIRING.md`. Test in an isolated VM: `npm run test:sim`. In Sim the DigiKey cache is the `digikey_cache` table (`src/sha1.ts` makes the keys)
- `samples/company-rules.json` — example learned rules (same shape as the `company_rules` table)
- `src/sim.ts` — run a deployed Sim workflow over HTTP
- `src/claude.ts` — direct Claude calls (`claude-opus-5-5`)
- `samples/demo-bom.csv` — test BOM with deliberate problems
- `docs/HACKATHON.md` — official challenge brief, requirements, judging criteria, submission
- `docs/` — idea, plan (Sim blocks, tables, check formulas), tasks

## Commands
```bash
npm install
cp .env.example .env            # fill in keys; never commit .env
npm run dk -- part TPS63020DSJR 100
npm run dk -- search "3.3V buck-boost" 10
npm run dk -- subs MCP1700T-3302E/TT
npm run dk -- bom samples/demo-bom.csv 100 [samples/company-rules.json]   # -> out/demo-bom.lookup.json + out/demo-bom.score.json
npm run dk -- score out/demo-bom.lookup.json [samples/company-rules.json] # re-score offline, no API calls
npm run dk -- fix out/demo-bom.lookup.json [samples/company-rules.json]   # fix + re-check red lines -> out/demo-bom.fix.json + out/demo-bom.fixed.csv
npm run claude -- "hello"
npm run sim -- "hello"
npm run typecheck
```
Node 23.6+ runs `.ts` directly (type stripping), so: no enums/namespaces/parameter properties, and imports use `.ts` extensions.
