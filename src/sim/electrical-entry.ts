// Sim Function block entry for the electrical checks (HW Design Pipeline v2: "Code Checks" and
// "Code Checks Retry"). Bundled by scripts/build-electrical.ts into sim/blocks/electrical-*.js.
//   ELECTRICAL.check(...)  first pass: DigiKey lookups for loads/regulators without curated facts + all checks
//   ELECTRICAL.retry(...)  after the Revise Agent: keeps rails that passed, retries failed rails with new candidates
//   ELECTRICAL.rules(...)  Rules Summary replacement: applies the run's min_stock to stock rules
//   ELECTRICAL.catalog()   regulator catalog text for agent prompts
import { configure, lookupMpn, setCache, type CacheEntry, type DigiKeyConfig } from "../digikey.ts";
import { LOADS, REGULATORS, candidateMap, catalogText, runChecks, type BoardResult, type Candidates, type CompanyRule, type DistributorPart, type Pick, type Requirements } from "../electrical.ts";

/** Sim inlines block outputs as values; accept raw values, JSON strings, and {result: ...} wrappers. */
function unwrap<T>(v: unknown): T {
  let x: any = v;
  if (typeof x === "string") {
    try {
      x = JSON.parse(x);
    } catch {
      return x as T;
    }
  }
  if (x && typeof x === "object" && !Array.isArray(x) && "result" in x && Object.keys(x).length <= 3) x = x.result;
  return x as T;
}

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const known = (mpn: string) => [LOADS, REGULATORS].some((t) => Object.keys(t).some((k) => norm(k) === norm(mpn)));

let ready = false;
async function lookups(mpns: string[], digikey: DigiKeyConfig | undefined, max = 24) {
  const out: Record<string, DistributorPart | undefined> = {};
  const errors: string[] = [];
  const id = typeof digikey?.clientId === "string" ? digikey.clientId.trim() : "";
  if (!id || id.startsWith("{{")) return { out, errors: mpns.length ? ["no DigiKey credentials: lookups skipped"] : [] };
  if (!ready) {
    configure({ ...digikey!, noCache: false } as DigiKeyConfig);
    const mem = new Map<string, CacheEntry>();
    setCache({ async get(k) { return mem.get(k); }, async set(k, v) { mem.set(k, v); } });
    ready = true;
  }
  const todo = [...new Set(mpns.filter((m) => m && !known(m)))].slice(0, max);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, todo.length) }, async () => {
      while (i < todo.length) {
        const mpn = todo[i++];
        const r = await lookupMpn(mpn, 1);
        if (r.part) out[norm(mpn)] = { mpn: r.part.mpn, manufacturer: r.part.manufacturer, category: (r.part as any).category, description: r.part.description, parameters: r.part.parameters ?? {} };
        else errors.push(`${mpn}: ${r.error ? "lookup error" : `no exact DigiKey match (${r.match})`}`);
      }
    }),
  );
  return { out, errors };
}

/** Accepts {rail: [mpn]}, [mpn], or [{rail, candidates}] (structured-output friendly). */
function toCandidates(v: unknown): Candidates {
  const x = unwrap<any>(v);
  if (Array.isArray(x) && x.length && typeof x[0] === "object" && x[0] && "rail" in x[0]) return Object.fromEntries(x.map((e: any) => [e.rail, e.candidates ?? e.mpns ?? []]));
  return Array.isArray(x) ? x : x && typeof x === "object" ? x : [];
}
const allMpns = (c: Candidates) => (Array.isArray(c) ? c : Object.values(c).flat());

export interface CheckArgs {
  req: unknown; // <requirementsagent>
  picks: unknown; // <partsagent.picks>
  candidates: unknown; // <partsagent.regulator_candidates> or <partsagent.rail_regulators>
  seed?: unknown; // <start.seed_regulator>
  maxTries?: unknown; // <start.max_retries>
  rules?: unknown; // <rulessummary.result.rules>
  digikey?: DigiKeyConfig;
}

export async function check(a: CheckArgs) {
  const picks = unwrap<Pick[]>(a.picks) || [];
  const candidates = toCandidates(a.candidates);
  const seed = typeof a.seed === "string" ? a.seed : "";
  const { out, errors } = await lookups([...picks.map((p) => p.mpn), ...allMpns(candidates), seed], a.digikey);
  const r = runChecks({ req: unwrap<Requirements>(a.req), picks, candidates, seed, maxTries: Number(a.maxTries) || 3, rules: unwrap<CompanyRule[]>(a.rules) || [], distributor: out });
  if (errors.length) r.board.unverified.push(...errors.map((e) => `lookup: ${e}`));
  return { ...r, distributor: out };
}

export async function retry(a: { prior: unknown; req: unknown; picks: unknown; candidates: unknown; maxTries?: unknown; rules?: unknown; digikey?: DigiKeyConfig }) {
  const prior = unwrap<{ board?: BoardResult; keep?: Record<string, string>; failed_rails?: string[]; distributor?: Record<string, DistributorPart> }>(a.prior) || {};
  const req = unwrap<Requirements>(a.req);
  let candidates = toCandidates(a.candidates);
  // A flat list from the Revise Agent applies to every rail that failed (or the first rail).
  if (Array.isArray(candidates)) {
    const failed = prior.failed_rails?.length ? prior.failed_rails : Object.keys(candidateMap(candidates, req));
    candidates = Object.fromEntries(failed.map((r) => [r, candidates as string[]]));
  }
  const { out, errors } = await lookups(allMpns(candidates), a.digikey);
  const r = runChecks({
    req,
    picks: unwrap<Pick[]>(a.picks) || [],
    candidates,
    seed: "",
    maxTries: Number(a.maxTries) || 3,
    rules: unwrap<CompanyRule[]>(a.rules) || [],
    distributor: { ...(prior.distributor ?? {}), ...out },
    board: prior.board,
    keep: prior.keep,
  });
  if (errors.length) r.board.unverified.push(...errors.map((e) => `lookup: ${e}`));
  return r;
}

export function catalog() {
  return catalogText();
}

/** Rules Summary with a per-run stock threshold: min_stock replaces the value of every active `stock gte` rule. */
export function rules(a: { rows: unknown; minStock?: unknown }) {
  const rows = (unwrap<any[]>(a.rows) || []).map((r) => (r && typeof r === "object" && "data" in r ? r.data : r)).filter(Boolean);
  const min = Number(a.minStock);
  const override = Number.isFinite(min) && min > 0;
  let applied = false;
  const out = rows.map((r: any) => {
    if (!override || r.field !== "stock" || r.op !== "gte") return r;
    applied = true;
    return { ...r, value: min, reason: `${r.reason ?? ""} [this run: min_stock ${min}; table value ${JSON.stringify(r.value)}]`.trim() };
  });
  if (override && !applied) out.push({ rule_id: "RUN-MIN-STOCK", scope: "global", field: "stock", op: "gte", value: min, level: "red", active: true, reason: `min_stock ${min} (workflow start input)` });
  return {
    rules: out,
    count: out.length,
    min_stock: override ? min : null,
    detail: `${out.length} active rules: ${out.map((r: any) => `${r.rule_id} ${r.field} ${r.op} ${JSON.stringify(r.value)}`).join("; ")}${override ? ` (min_stock ${min} for this run)` : ""}`,
  };
}
