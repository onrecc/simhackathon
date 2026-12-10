# Design

How the web front-end looks and why. Keep every page in line with this file.

## Principles
- **Bland first.** Near-monochrome. No accent colour yet; add one later, never the reverse.
- **Every word does a job.** No eyebrow lines, helper hints ("Enter to start", "about 3 minutes"), section labels that repeat what's obvious, tags, badges for decoration, or marketing filler.
- **Show the work.** The AI's steps and the mistakes it catches are the product. Real numbers, real part numbers, nothing invented in the UI.
- **No AI-slop look:** no gradients, glows, sparkles, emoji, glassmorphism, or big rounded "feature cards".

## Tokens (web/styles.css `:root`)
| Token | Value | Use |
|---|---|---|
| `--bg` | `#fbfbfa` | page |
| `--field` | `#fff` | bar, cards, table |
| `--ink` | `#18181b` | text, primary button |
| `--dim` | `#6b6b70` | secondary text |
| `--faint` | `#a1a1a6` | placeholder, timestamps |
| `--line` | `#e3e3e0` | borders, dividers |
| `--red` `--amber` `--green` | `#c2410c` `#ca8a04` `#15803d` | **risk flags and check results only** |

- Type: Inter 400/500/600; part numbers and measured values in JetBrains Mono. Body 15px, headline 40px/500, tight tracking (-0.025em).
- Radius 14px for the bar, 10px for cards, pills fully round.
- Background: the "sheet" grid, 1px lines at 24px, ink at 4.5% opacity, on every page.
- Motion: 150 ms colour/border transitions; new timeline rows fade in (200 ms). Nothing loops except the running spinner.

## Product
BOM Check: an assistant for hardware designers. Upload or paste a BOM (.csv or .txt) plus a line about the board; it shows the mistakes, why they fail, and re-checked fixes.

## Homepage
Header (wordmark left, a few plain links right), then centered: headline, one line under it, a wide prompt bar (760px: attach button, text, arrow button; an attached file shows as a chip; files can be dropped anywhere), and pills for sample BOMs and a finished check. Footer: one faint credit line. Nothing else.

## Run page
One column, 760px, same header and grid.
1. **Title:** the user's idea as written, with the run state on the right in plain words ("Designing…", "Done", "Done: 2 parts need a person").
2. **Timeline:** one row per pipeline step: a status mark, the step name, a one-line summary. Click a row to expand the full detail (mono, pre-wrapped). Marks: empty ring = waiting, spinner = running, filled dot = passed, the risk colours for fixed / needs review / failed.
3. **Caught and fixed:** one card per mistake: old part struck through → new part, the problem, the numbers that prove it, the fix, the re-check result. This is the moment to remember: it gets the most space.
4. **Parts list:** a plain table (ref, part, qty, risk), risk shown as a coloured dot plus the word.
5. **Lessons for the next design:** a short list.

Sections appear only once they have content; while running, the timeline is the page.

## Copy
Plain words for people who aren't hardware engineers where possible, but keep the real part numbers and volts. Sentence case everywhere.
