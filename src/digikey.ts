// DigiKey Product Information v4 client: OAuth (client credentials), lookups, normalized part records,
// and an on-disk cache (the API allows ~120 calls/min and ~1,000/day).
// Docs: https://developer.digikey.com/products/product-information-v4
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

// ---------- config ----------

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} - add it to .env (see .env.example)`);
  return v;
}

const sandbox = () => process.env.DIGIKEY_SANDBOX === "true";
const host = () => (sandbox() ? "https://sandbox-api.digikey.com" : "https://api.digikey.com");
const CACHE_DIR = ".cache/digikey";
const CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 h is plenty for a hackathon

// ---------- normalized output ----------

export type Lifecycle = "active" | "nrnd" | "last_time_buy" | "obsolete" | "discontinued" | "preliminary" | "unknown";

export interface PriceBreak {
  qty: number;
  unitPrice: number;
}

export interface PartRecord {
  source: "digikey" | "digikey-sandbox";
  mpn: string;
  manufacturer: string;
  description: string;
  digikeyPn?: string;
  productUrl?: string;
  datasheetUrl?: string;
  category?: string;
  series?: string;
  lifecycle: Lifecycle;
  lifecycleRaw?: string; // DigiKey's own status text
  lastBuyDate?: string;
  stock: number; // 0 when DigiKey reports none (it returns null QuantityAvailable for out-of-stock parts)
  normallyStocking?: boolean;
  backorderAllowed?: boolean;
  ncnr?: boolean; // non-cancellable, non-returnable
  leadWeeks?: number;
  packaging?: string; // packaging of the chosen variation (Cut Tape, Tape & Reel, ...)
  moq?: number;
  standardPack?: number;
  priceBreaks: PriceBreak[];
  unitPrice?: number; // at the requested qty, from priceBreaks; undefined = DigiKey lists no price (not orderable now)
  rohs?: string;
  reach?: string;
  msl?: string;
  eccn?: string;
  htsus?: string;
  parameters: Record<string, string>; // e.g. "Voltage - Output (Min/Fixed)": "3.3V"
}

export type MatchType = "exact" | "fuzzy" | "none";

export interface LookupResult {
  query: string;
  match: MatchType;
  part?: PartRecord; // set when match === "exact"
  candidates: PartRecord[]; // close matches when not exact
  error?: string;
}

// ---------- auth ----------

let token: { value: string; expiresAt: number } | undefined;

async function getToken(): Promise<string> {
  if (token && Date.now() < token.expiresAt - 30_000) return token.value;
  const res = await fetch(`${host()}/v1/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env("DIGIKEY_CLIENT_ID"),
      client_secret: env("DIGIKEY_CLIENT_SECRET"),
      grant_type: "client_credentials",
    }),
  });
  if (!res.ok) throw new Error(`DigiKey token ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { access_token: string; expires_in?: number };
  token = { value: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 600) * 1000 };
  return token.value;
}

// ---------- raw HTTP with cache ----------

class DigiKeyHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function dk(path: string, init: { method?: "GET" | "POST"; body?: unknown } = {}): Promise<any> {
  const key = createHash("sha1")
    .update(`${host()} ${init.method ?? "GET"} ${path} ${JSON.stringify(init.body ?? null)}`)
    .digest("hex");
  const file = `${CACHE_DIR}/${key}.json`;
  if (process.env.DIGIKEY_NO_CACHE !== "true") {
    try {
      const hit = JSON.parse(await readFile(file, "utf8")) as { at: number; status: number; data: any };
      if (Date.now() - hit.at < CACHE_TTL_MS) {
        if (hit.status === 404) throw new DigiKeyHttpError(404, "not found (cached)");
        return hit.data;
      }
    } catch (e) {
      if (e instanceof DigiKeyHttpError) throw e;
    }
  }

  const doFetch = async () =>
    fetch(`${host()}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${await getToken()}`,
        "X-DIGIKEY-Client-Id": env("DIGIKEY_CLIENT_ID"),
        "X-DIGIKEY-Locale-Site": process.env.DIGIKEY_LOCALE_SITE ?? "US",
        "X-DIGIKEY-Locale-Language": "en",
        "X-DIGIKEY-Locale-Currency": process.env.DIGIKEY_LOCALE_CURRENCY ?? "USD",
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });

  let res = await doFetch();
  if (res.status === 429) {
    const wait = Number(res.headers.get("Retry-After") ?? "5");
    await new Promise((r) => setTimeout(r, wait * 1000));
    res = await doFetch();
  }
  await mkdir(CACHE_DIR, { recursive: true });
  if (res.status === 404) {
    await writeFile(file, JSON.stringify({ at: Date.now(), status: 404, data: null }));
    throw new DigiKeyHttpError(404, `DigiKey 404 for ${path}`);
  }
  if (!res.ok) {
    const hint = res.status === 403 ? " (is the app subscribed to Product Information v4?)" : "";
    throw new DigiKeyHttpError(res.status, `DigiKey ${res.status}${hint}: ${(await res.text()).slice(0, 300)}`);
  }
  const data = await res.json();
  await writeFile(file, JSON.stringify({ at: Date.now(), status: res.status, data }));
  return data;
}

// ---------- normalization ----------

export function normMpn(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function toLifecycle(status: string | undefined, p: any): Lifecycle {
  const s = (status ?? "").toLowerCase();
  if (s.includes("obsolete")) return "obsolete";
  if (s.includes("last time")) return "last_time_buy";
  if (s.includes("not for new") || s.includes("nrnd")) return "nrnd";
  if (s.includes("discontinued") || p?.Discontinued) return "discontinued";
  if (s.includes("preliminary")) return "preliminary";
  if (p?.EndOfLife) return "last_time_buy";
  if (s.includes("active")) return "active";
  return "unknown";
}

function priceAt(breaks: PriceBreak[], qty: number): number | undefined {
  let best: number | undefined;
  for (const b of [...breaks].sort((a, z) => a.qty - z.qty)) if (b.qty <= qty) best = b.unitPrice;
  return best ?? breaks[0]?.unitPrice;
}

function deepestCategory(c: any): string | undefined {
  let name: string | undefined = c?.Name;
  while (c?.ChildCategories?.length) {
    c = c.ChildCategories[0];
    name = c?.Name ?? name;
  }
  return name;
}

/** Map one DigiKey v4 Product object to a PartRecord. `qty` picks the price break. */
export function normalize(p: any, qty = 1): PartRecord {
  const all: any[] = p?.ProductVariations ?? [];
  // Skip third-party Marketplace listings unless they're the only option.
  const variations = all.some((v) => !v.MarketPlace) ? all.filter((v) => !v.MarketPlace) : all;
  // Prefer a variation that can cover qty with the lowest MOQ; Cut Tape usually wins for prototypes.
  const v =
    [...variations].sort((a, b) => {
      const okA = (a.QuantityAvailableforPackageType ?? 0) >= qty ? 0 : 1;
      const okB = (b.QuantityAvailableforPackageType ?? 0) >= qty ? 0 : 1;
      return okA - okB || (a.MinimumOrderQuantity ?? 1e9) - (b.MinimumOrderQuantity ?? 1e9);
    })[0] ?? {};
  const priceBreaks: PriceBreak[] = (v.StandardPricing ?? []).map((b: any) => ({
    qty: Number(b.BreakQuantity),
    unitPrice: Number(b.UnitPrice),
  }));
  const parameters: Record<string, string> = {};
  for (const prm of p?.Parameters ?? []) if (prm?.ParameterText) parameters[prm.ParameterText] = String(prm.ValueText ?? "");
  const c = p?.Classifications ?? {};
  return {
    source: sandbox() ? "digikey-sandbox" : "digikey",
    mpn: p?.ManufacturerProductNumber ?? "",
    manufacturer: p?.Manufacturer?.Name ?? "",
    description: p?.Description?.ProductDescription ?? p?.Description?.DetailedDescription ?? "",
    digikeyPn: v.DigiKeyProductNumber,
    productUrl: p?.ProductUrl,
    datasheetUrl: p?.DatasheetUrl,
    category: deepestCategory(p?.Category),
    series: p?.Series?.Name && p.Series.Name !== "-" ? p.Series.Name : undefined,
    lifecycle: toLifecycle(p?.ProductStatus?.Status, p),
    lifecycleRaw: p?.ProductStatus?.Status,
    lastBuyDate: p?.DateLastBuyChance ?? undefined,
    // productdetails leaves QuantityAvailable null; stock then lives on the packaging variations.
    stock: Number(p?.QuantityAvailable ?? Math.max(0, ...variations.map((x) => Number(x.QuantityAvailableforPackageType ?? 0)))),
    normallyStocking: p?.NormallyStocking,
    backorderAllowed: p?.BackOrderNotAllowed != null ? !p.BackOrderNotAllowed : undefined,
    ncnr: p?.Ncnr,
    leadWeeks: p?.ManufacturerLeadWeeks != null ? Number(p.ManufacturerLeadWeeks) : undefined,
    packaging: v.PackageType?.Name,
    moq: v.MinimumOrderQuantity,
    standardPack: v.StandardPackage,
    priceBreaks,
    unitPrice: priceBreaks.length ? priceAt(priceBreaks, qty) : Number(p?.UnitPrice) > 0 ? Number(p.UnitPrice) : undefined,
    rohs: c.RohsStatus,
    reach: c.ReachStatus,
    msl: c.MoistureSensitivityLevel,
    eccn: c.ExportControlClassNumber,
    htsus: c.HtsusCode,
    parameters,
  };
}

// ---------- public API ----------

/** Keyword / parametric-ish search. Use for part selection ("3.3V buck-boost QFN"). */
export async function search(keywords: string, limit = 10, qty = 1): Promise<PartRecord[]> {
  const data = await dk("/products/v4/search/keyword", {
    method: "POST",
    body: { Keywords: keywords, Limit: limit, Offset: 0 },
  });
  const products: any[] = [...(data?.ExactMatches ?? []), ...(data?.Products ?? [])];
  const seen = new Set<string>();
  return products
    .map((p) => normalize(p, qty))
    .filter((r) => (seen.has(r.mpn) ? false : (seen.add(r.mpn), true)));
}

/** Look up one manufacturer (or DigiKey) part number. Falls back to keyword search for close matches. */
export async function lookupMpn(mpn: string, qty = 1): Promise<LookupResult> {
  const query = mpn.trim();
  try {
    const data = await dk(`/products/v4/search/${encodeURIComponent(query)}/productdetails`);
    const part = normalize(data?.Product ?? data, qty);
    // productdetails can resolve a DigiKey PN or a near-miss; only call it exact if the MPN matches.
    const exact = normMpn(part.mpn) === normMpn(query) || normMpn(part.digikeyPn ?? "") === normMpn(query);
    return exact ? { query, match: "exact", part, candidates: [] } : { query, match: "fuzzy", candidates: [part] };
  } catch (e) {
    if (!(e instanceof DigiKeyHttpError && e.status === 404)) return { query, match: "none", candidates: [], error: String(e) };
  }
  try {
    const candidates = await search(query, 5, qty);
    const exact = candidates.find((c) => normMpn(c.mpn) === normMpn(query));
    if (exact) return { query, match: "exact", part: exact, candidates: [] };
    return { query, match: candidates.length ? "fuzzy" : "none", candidates };
  } catch (e) {
    return { query, match: "none", candidates: [], error: String(e) };
  }
}

export interface Substitute {
  mpn: string;
  manufacturer: string;
  description: string;
  digikeyPn?: string;
  stock: number;
  unitPrice?: number;
  type?: string; // DigiKey's substitute type, e.g. "Direct", "Similar"
  productUrl?: string;
}

/** DigiKey's own substitute list for a part. Claude still has to judge form-fit-function. */
export async function substitutes(mpn: string): Promise<Substitute[]> {
  try {
    const data = await dk(`/products/v4/search/${encodeURIComponent(mpn)}/substitutions`);
    const seen = new Set<string>();
    const list: Substitute[] = (data?.ProductSubstitutes ?? []).map((s: any) => ({
      mpn: s.ManufacturerProductNumber ?? "",
      manufacturer: s.Manufacturer?.Name ?? "",
      description: s.Description ?? "",
      digikeyPn: s.DigiKeyProductNumber,
      stock: Number(s.QuantityAvailable ?? 0),
      unitPrice: s.UnitPrice != null ? Number(s.UnitPrice) : undefined,
      type: s.SubstituteType,
      productUrl: s.ProductUrl,
    }));
    // DigiKey lists one entry per packaging; keep one per MPN.
    return list.filter((x) => (seen.has(x.mpn) ? false : (seen.add(x.mpn), true)));
  } catch (e) {
    if (e instanceof DigiKeyHttpError && e.status === 404) return [];
    throw e;
  }
}
