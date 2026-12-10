// DigiKey Key Check: one cheap call with the primary DigiKey app; if it is rate-limited (429, e.g. the daily
// limit) or refused, try the backup app (DIGIKEY_CLIENT_ID_BACKUP / DIGIKEY_CLIENT_SECRET_BACKUP).
// Every DigiKey call in this workflow then uses the key chosen here:
//   ($ref.digikeykeycheck.result.backup ? $env.DIGIKEY_CLIENT_ID_BACKUP : $env.DIGIKEY_CLIENT_ID)
// Returns only which key to use, never a secret.
const host = $env.DIGIKEY_SANDBOX === "true" ? "https://sandbox-api.digikey.com" : "https://api.digikey.com";
const enc = (s) => encodeURIComponent(String(s));
async function probe(id, secret) {
  if (!id || !secret || String(id).startsWith("{{")) return { ok: false, status: "not set" };
  try {
    const t = await fetch(host + "/v1/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "client_id=" + enc(id) + "&client_secret=" + enc(secret) + "&grant_type=client_credentials",
    });
    if (!t.ok) return { ok: false, status: "token " + t.status };
    const tok = (await t.json()).access_token;
    const r = await fetch(host + "/products/v4/search/TPS63802DLAR/productdetails", {
      headers: { Authorization: "Bearer " + tok, "X-DIGIKEY-Client-Id": String(id), "X-DIGIKEY-Locale-Site": "US", "X-DIGIKEY-Locale-Language": "en", "X-DIGIKEY-Locale-Currency": "USD", Accept: "application/json" },
    });
    return { ok: r.status !== 429 && r.status !== 401 && r.status !== 403, status: r.status };
  } catch (e) {
    return { ok: false, status: "error " + String(e && e.message || e).slice(0, 80) };
  }
}
const primary = await probe($env.DIGIKEY_CLIENT_ID, $env.DIGIKEY_CLIENT_SECRET);
let backup = false, backupStatus = "not tried";
if (!primary.ok) {
  const b = await probe($env.DIGIKEY_CLIENT_ID_BACKUP, $env.DIGIKEY_CLIENT_SECRET_BACKUP);
  backupStatus = b.status;
  backup = b.ok;
}
return {
  backup,
  key: backup ? "backup" : "primary",
  primary_status: primary.status,
  backup_status: backupStatus,
  detail: backup ? "primary DigiKey app unavailable (" + primary.status + "); using the backup app" : primary.ok ? "primary DigiKey app OK" : "primary DigiKey app unavailable (" + primary.status + ") and backup unavailable (" + backupStatus + "); lookups will fall back to digikey_cache",
};
