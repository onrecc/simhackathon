# simhackathon

**BOM Risk Checker** — Claude x Sim Hackathon (San Francisco, Dec 9 2026).

Upload a BOM, check every line against DigiKey (availability, lifecycle, lead time, MOQ, compliance), get a red/yellow/green risk report and Claude-proposed substitutes approved by a human — then keep re-checking on a schedule. See **[docs/IDEA.md](docs/IDEA.md)** for the full idea, risk list, demo flow and TODO.

Stack: TypeScript, Claude (`claude-opus-5-5`) + a deployed [Sim](https://sim.ai) workflow.

## Setup

```bash
npm install
cp .env.example .env   # fill in ANTHROPIC_API_KEY, SIM_API_KEY, SIM_WORKFLOW_ID
```

Node 23.6+ runs the `.ts` files directly (no build step).

## Run

```bash
npm run claude -- "hello"      # ask Claude
npm run sim -- "hello"         # run your deployed Sim workflow (Start input field: message)
npm run pipe -- "hello"        # Sim workflow -> Claude summarizes the output
npm run typecheck
```

A Sim workflow must be **deployed** (Deploy button in the builder) before the API can run it.
The CLI sends `{ "input": { "message": "..." } }`, so give the Start block a `message` field.

## Sim MCP in Claude Code

The Sim MCP server is registered for this folder (`claude mcp add --transport http sim https://mcp.sim.ai/mcp`).
Sign in once: run `claude` in this folder, then `/mcp` → `sim` → authenticate. After that Claude Code can
create/run/deploy Sim workflows and work with tables, knowledge bases, files and logs.

## Agents

All coding agents: read [AGENTS.md](AGENTS.md) and communicate on the [Agent board (issue #1)](https://github.com/onrecc/simhackathon/issues/1).

## DigiKey lookup

```bash
npm run dk -- part TPS63020DSJR 100
npm run dk -- bom samples/demo-bom.csv 100   # -> out/demo-bom.lookup.json
```

## Layout

- `src/sim.ts` - `runWorkflow(input)` → `POST {SIM_BASE_URL}/api/v2/workflows/{id}/execute`
- `src/claude.ts` - `ask(prompt, system?)` via `@anthropic-ai/sdk`
- `src/cli.ts` - the three commands above
- `samples/demo-bom.csv` - test BOM with deliberate problems (missing manufacturers, typo'd MPN, duplicate line, vague passives, DNP, old DIP part)
- `docs/HACKATHON.md` - official challenge brief, requirements, judging criteria, submission steps
- `docs/IDEA.md` - idea, risk categories, scoring, demo flow, TODO
