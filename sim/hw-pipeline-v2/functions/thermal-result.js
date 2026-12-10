// Plain-English thermal row. A failed child run never breaks the pipeline: it is logged as skipped.
const c = $ref.powerbudgetcheck && $ref.powerbudgetcheck.result; const d = c && (c.data || c);
if (!d || !d.thermal) return { status: "skipped", fail: false, warn: false, detail: "thermal check skipped (Power Budget Check did not return a result)", regulator: String($ref.buildbom.result.regulator || "") };
const t = d.thermal, r = d.regulator || {}; const fail = d.pass === false || (d.failures || []).some(f => f.rule === "thermal");
const warn = !fail && (d.warnings || []).length > 0;
const mpn = r.mpn || String($ref.buildbom.result.regulator || "");
const rise = Math.round((Number(t.tj_c) - Number(t.ambient_c)) * 10) / 10;
const detail = (fail ? "FAIL: " : "ok: ") + mpn + " runs about " + rise + " C above ambient (junction " + t.tj_c + " C at " + t.ambient_c + " C ambient" + (t.ambient_source === "assumed" ? ", assumed" : "") + ", " + t.pd_mw + " mW lost in the " + (t.package || r.package || "regulator") + "); limit " + t.tj_limit_c + " C (" + t.tj_max_c + " C max minus a 20 C margin)" + (d.runtime_h ? "; sleep-aware battery estimate " + d.runtime_h + " h" + (d.runtime_target_h ? " vs " + d.runtime_target_h + " h target" : "") : "");
return { status: fail ? "failed" : "passed", fail, warn, detail, regulator: mpn, tj_c: t.tj_c, tj_limit_c: t.tj_limit_c, rise_c: rise, pd_mw: t.pd_mw };
