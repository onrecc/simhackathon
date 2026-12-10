// Bundle for "HW Design Pipeline v2 (CLI)" fix loop: wraps Rene's src/sim/entry.ts prepare + fix-core with a
// 3-attempt pick/recheck where each failed re-check feeds the next attempt (like src/fix.ts).
import { prepare as renePrepare, finalize as reneFinalize, configureWithSimCache, DIGIKEY_CACHE_TABLE, type RedLineItem } from "../../../src/sim/entry.ts";
import { normMpn, type DigiKeyConfig } from "../../../src/digikey.ts";
import { afterOf, brief, prepareCandidates, recheckPick } from "../../../src/fix-core.ts";
import type { CompanyRule } from "../../../src/score.ts";

function unwrap(v: any): any {
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { return v; } }
  return v;
}
function toRules(rows: any): CompanyRule[] {
  const list = unwrap(rows);
  if (!Array.isArray(list)) return [];
  return list.map((r: any) => (r && typeof r === "object" && "data" in r ? r.data : r)).filter((r: any) => r && r.field && r.op)
    .map((r: any) => ({ ...r, value: typeof r.value === "string" && /^[\[{]/.test(r.value.trim()) ? JSON.parse(r.value) : r.value, active: r.active === undefined ? true : r.active === true || r.active === "true" }))
    .filter((r: any) => r.scope !== "block_type");
}

// simCacheKey = $env.SIM_CACHE_KEY: DigiKey responses are read from / written to the shared Sim table digikey_cache.
export async function prepare(input: { bomCsv: string; buildQty: number; rules: any; digikey: DigiKeyConfig; simCacheKey?: string }) {
  const p = await renePrepare({ bomCsv: input.bomCsv, buildQty: input.buildQty, rules: toRules(input.rules), digikey: input.digikey, simCache: { apiKey: input.simCacheKey, ...DIGIKEY_CACHE_TABLE } });
  // Per-line state carried through the loop.
  const items = p.redLines.map((r) => ({ ...r, attempt: 1, history: [] as any[], rejected: [normMpn(r.lookup.mpn || "")], done: false }));
  return { ...p, items };
}

function pickPrompt(item: any, cands: any[], rules: CompanyRule[]) {
  const l = item.lookup;
  const original = l.lookup.part ? brief(l.lookup.part) : { bomDescription: l.description, footprint: l.footprint, mpn: l.mpn };
  return [
    `BOM line ${l.line} (${l.designators.join(", ") || "no designators"}), required quantity ${l.requiredQty}. Attempt ${item.attempt}.`,
    `Original part: ${JSON.stringify(original)}`,
    `Why it fails review: ${item.failing.join(" | ")}`,
    rules.length ? `Company rules (hard constraints): ${rules.map((r) => `${r.field} ${r.op} ${JSON.stringify(r.value)} (${r.reason})`).join("; ")}` : "",
    item.history.length ? `Earlier attempts that FAILED re-check (do not repeat):\n${item.history.map((h: any) => `- ${h.chosen ?? "none"}: ${h.failing?.join("; ") ?? h.reason}`).join("\n")}` : "",
    cands.length ? `Candidates (same package, no red review signal):\n${JSON.stringify(cands.map(brief), null, 1)}` : "Candidates: none passed the filters. Answer NONE.",
    `Pick the safest drop-in replacement: same function, same footprint/pinout, ratings equal or better, active lifecycle, enough stock. Prefer the same manufacturer family when equally good, then lower price. If none is safe, choice_mpn = "NONE".`,
  ].filter(Boolean).join("\n\n");
}

/** Build the candidate list + prompt for this attempt (attempt 1 uses Rene's prepared candidates). */
export async function prep(input: { item: any; prior?: any; rules: any; digikey: DigiKeyConfig; maxAttempts: number; simCacheKey?: string }) {
  configureWithSimCache(input.digikey, input.simCacheKey);
  const rules = toRules(input.rules);
  let item = unwrap(input.item);
  const prior = unwrap(input.prior);
  if (prior && prior.item) item = prior.item;
  if (item.done || item.attempt > (Number(input.maxAttempts) || 3)) return { skip: true, item, prompt: 'Nothing to do. Reply with choice_mpn "NONE" and reason "skipped".' };
  if (item.attempt === 1 && item.candidateMpns) {
    const cands = item.candidateMpns.length ? (await prepareCandidates(item.lookup, rules, 1, new Set(item.rejected))).scored.map((x) => x.c) : [];
    return { skip: false, item: { ...item, cands: cands.map((c) => c.mpn) }, prompt: pickPrompt(item, cands, rules) };
  }
  const { scored } = await prepareCandidates(item.lookup, rules, item.attempt, new Set(item.rejected));
  const cands = scored.map((x) => x.c);
  return { skip: false, item: { ...item, cands: cands.map((c) => c.mpn) }, prompt: pickPrompt(item, cands, rules) };
}

/** Re-look-up + re-score the agent's pick; on failure, record why and advance the attempt. */
export async function tryPick(input: { prep: any; pick: any; rules: any; digikey: DigiKeyConfig; simCacheKey?: string }) {
  configureWithSimCache(input.digikey, input.simCacheKey);
  const rules = toRules(input.rules);
  const pr = unwrap(input.prep);
  const item = { ...pr.item };
  if (pr.skip) return { item };
  const pick = unwrap(input.pick) || {};
  const choice = String(pick.choice_mpn ?? "NONE");
  const h: any = { attempt: item.attempt, chosen: undefined, reason: String(pick.reason ?? ""), fitRisks: pick.fit_risks ?? [], candidates: (item.cands || []).length };
  if (choice !== "NONE") {
    if (!(item.cands || []).some((m: string) => normMpn(m) === normMpn(choice))) { h.failing = [`${choice} not in candidate list`]; }
    else {
      h.chosen = choice;
      const re = await recheckPick(item.lookup, choice, rules);
      h.overall = re.overall; h.failing = re.failing;
      if (re.pass && re.part) { item.done = true; item.fixed = { after: afterOf(re.part, re.overall), reason: h.reason, fitRisks: h.fitRisks }; }
      else item.rejected = [...item.rejected, normMpn(choice)];
    }
  } else h.failing = [`no drop-in: ${h.reason}`];
  item.history = [...item.history, h];
  if (!item.done) item.attempt += 1;
  return { item };
}

/** One line's outcome for logging. */
export function lineResult(input: { tri: any }) {
  const item = unwrap(input.tri).item;
  const old = item.lookup.mpn || "(no MPN)";
  if (item.done) {
    return { kind: "recheck", index: item.index, line: item.line, designators: item.designators, requiredQty: item.requiredQty,
      before: { mpn: old, manufacturer: item.lookup.manufacturer, overall: "red", problems: item.failing },
      attempts: item.history.map((h: any) => ({ ...h, recheck: h.overall ? { overall: h.overall, failing: h.failing } : undefined })),
      status: "fixed", after: item.fixed.after,
      log_status: "fixed", new_mpn: item.fixed.after.mpn, attempts_used: item.history.length,
      detail: `${old} → ${item.fixed.after.mpn} (${item.fixed.after.overall}, stock ${item.fixed.after.stock}): ${item.fixed.reason}`.slice(0, 600) };
  }
  const last = item.history[item.history.length - 1];
  return { kind: "recheck", index: item.index, line: item.line, designators: item.designators, requiredQty: item.requiredQty,
    before: { mpn: old, manufacturer: item.lookup.manufacturer, overall: "red", problems: item.failing },
    attempts: item.history, status: "needs_review", log_status: "needs_review", new_mpn: "", attempts_used: item.history.length,
    detail: `${old}: no drop-in after ${item.history.length} attempt(s): ${last ? (last.failing || []).join("; ") || last.reason : "no candidates"}`.slice(0, 600) };
}

export function finalize(input: { prepared: any; results: any }) {
  return reneFinalize(input);
}
