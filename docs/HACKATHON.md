# Hackathon brief: Sim x Anthropic, "The Hardest Thing You Owned"

> Transcribed from the organizers' kickoff slides (14 slides, Dec 9 2026). Venue Wi-Fi and the Claude credit-claim link
> are left out on purpose: this repo is public. Ask a teammate for them.

## The prompt

Think back to your internship or job. Pick one responsibility you had to carry all the way through:

1. Did the work
2. Checked it
3. Caught your own mistakes
4. Got it reviewed
5. Fixed what came back
6. Did it again, a little better

"That loop is what ownership looks like. Now hand it to an agent."

## The challenge: build the agent that owns it now

It isn't enough for the agent to finish the task once. It must:

- **Keep working** for a long time, without you.
- **Remember** what it learned.

## Three requirements

| # | Requirement | Detail | Bar |
|---|---|---|---|
| 1 | Handle a real-sized case on its own | Too big for one shot: hundreds of records, dozens of files, many steps. | Runs **20+ minutes unattended** and still finishes correctly. |
| 2 | Loop until it's right | Does the work, checks its own output, fixes what's wrong, checks again. | When a reviewer pushes back, it revises. |
| 3 | Get better on the next case | Run case A, take the reviewer's feedback, then run case B in a **fresh run**. | Avoids case A's mistakes **without being reminded**. |

**Case A teaches, case B proves it:** run case A (work → check → fix → check) → review ("You're overweighting…") →
memory (lessons persist across runs) → fresh run on case B (avoids A's mistakes, unprompted).
The test: no one reminds it. What it learned on A shows up on B by itself.

## How we're judged

At judging time the judges give the agent **a new case with something broken in it, start it, and leave**. When they come back:

- **Did it finish?** Without anyone touching it.
- **Did it catch the problem?** And fix it, and check the fix.
- **Did it learn?** It carries what it learned from our earlier cases into theirs.
- **Would your old manager sign off?** On a real, hard problem someone would actually use this for.

| Criterion | Weight | What judges look for |
|---|---|---|
| 1. Hard problem | 25% | A really difficult, ambitious responsibility where the agent needed planning, checking and recovery. One prompt in a loop doesn't qualify. |
| 2. Runs on its own | 25% | On the judges' new case, the agent runs unattended, catches the planted problem, fixes it, re-checks and finishes correctly. |
| 3. Learns | 25% | It carries feedback from earlier cases forward and avoids repeating a mistake without being reminded. |
| 4. Would your manager sign off? | 25% | The output is good enough to use. It solves a real problem someone would use on Monday. |

### What this means for our pipeline

- The judges' run is **unattended**. The human-in-the-loop checkpoints in [PLAN.md](PLAN.md) must not block it:
  checkpoints should auto-approve (or be skipped) when no reviewer is present, with learned `company_rules` doing the reviewer's job.
- The judges' case will contain **a planted problem** (for a BOM: a typo'd MPN, obsolete part, missing manufacturer, stock shortfall,
  a regulator that fails its dropout check…). The agent must catch it, fix it, re-check, and finish.
- Learning must survive a **fresh run**: rules live in Sim Tables, not in a single execution's state.

## Example ideas from the slides (not ours)

| Idea | The job | The loop | Review | Case B |
|---|---|---|---|---|
| Hiring pipeline (people ops) | Screen 100 applicants against a rubric, write up the shortlist, draft outreach | Score, justify, spot-check for consistency, revise | "You're overweighting school name." | New role; applies the calibration, keeps scoring consistent |
| Closing the month (finance) | Reconcile 300 transactions across bank export, invoices and ledger; produce the close report | Match, flag mismatches, chase each down, re-reconcile | "These two are the same vendor under different names." | Next month's data; applies learned vendor aliases, flags only what's new |
| The bug no one wants (SWE) | A flaky failure in a real open-source repo: reproduce, fix, test, open a PR | Hypothesis, try a fix, run tests, fail, revise | "This fixes the symptom, not the race condition." | Second bug in the same codebase; goes straight for concurrency causes |

## Building with Sim

- **Sim Chat** ([sim.ai](https://sim.ai)): describe the agent in plain language and Sim builds the workflow.
- **Sim CLI** ([docs.sim.ai/cli](https://docs.sim.ai/cli)): `bun add -g sim` then `sim login`. JSON output for scripts and coding agents.
- **Sim MCP** ([docs.sim.ai/mcp/overview](https://docs.sim.ai/mcp/overview)): `claude mcp add --transport http sim https://mcp.sim.ai/mcp`
  (already registered for this folder, see the root README).

## Logistics

- **Claude API credits:** claim via the QR code / offer link on slide 2 (sign in to the Claude Platform, redeem the offer).
- **Sim sponsorship:** the group leader emails the organizers (address on slide 3), receives the Sim sponsorship invite, then invites the team.
- **Timeline:** build until **8:00 PM PT**. At 8 PM, email the submission (address on slide 14) with:
  - our **Sim workspace URL**
  - **every teammate's email**

  After 8 PM, the organizers judge every submission against the criteria above.
