// Turns the checker's raw findings (scoring codes, agent reasoning) into customer-facing text.
// Raw text stays available under "details". Pure, no I/O.
const Present = (() => {
  const KEYS = "stock|lead_time|orderable|stocking|lifecycle|handling|data_quality|rule:|vague |ldo_dropout|\\d+ candidates|confirm ";
  const splitReasons = (s) =>
    [].concat(s || []).flatMap((x) => String(x).split(new RegExp(`(?:;|,)\\s*(?=(?:${KEYS}))`))).map((x) => x.trim()).filter(Boolean);
  const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
  const n = (x) => Number(x).toLocaleString("en-US");

  // one raw reason -> { kind, text } or null (noise)
  function reason(r) {
    let m;
    if ((m = r.match(/^stock: stock (\d+) < required (\d+)/))) return { kind: +m[1] === 0 ? "nostock" : "lowstock", text: +m[1] === 0 ? `Out of stock (${n(m[2])} needed)` : `Only ${n(m[1])} in stock, ${n(m[2])} needed` };
    if ((m = r.match(/^lead_time: lead (\d+) w > (\d+) w/))) return { kind: "lead", text: `${m[1]}-week lead time (your limit is ${m[2]})` };
    if (/^orderable/.test(r)) return { kind: "order", text: "Can't be ordered from DigiKey right now" };
    if (/^stocking/.test(r)) return { kind: "order", text: "DigiKey doesn't normally stock it" };
    if ((m = r.match(/^lifecycle: (\w[\w ]*?)(?:, last buy (\d{4}-\d{2}-\d{2})\S*)?$/i))) return { kind: "eol", text: `${cap(m[1].toLowerCase())}${m[2] ? `, last buy was ${m[2]}` : ""}` };
    if (/^lifecycle/.test(r)) return { kind: "eol", text: cap(r.replace(/^lifecycle:\s*/, "")) };
    if (/^handling: MSL/.test(r)) return { kind: "note", text: "Moisture sensitive: needs dry storage or baking before assembly" };
    if (/^handling/.test(r)) return { kind: "note", text: cap(r.replace(/^handling:\s*/, "")) };
    if (/^data_quality: no MPN/.test(r)) return { kind: "nompn", text: "No part number in the BOM, only a description" };
    if (/^data_quality: duplicate MPN/.test(r)) return { kind: "dup", text: "Same part number appears on another line" };
    if (/^data_quality/.test(r)) return { kind: "data", text: cap(r.replace(/^data_quality:\s*/, "")) };
    if ((m = r.match(/^vague (\w+): BOM gives no (.+)$/))) return { kind: "vague", text: `Description doesn't give the ${m[1]}'s ${m[2].replace(/, (?=[^,]*$)/, " or ")}` };
    if (/^ldo_dropout/.test(r)) return { kind: "dropout", text: "The regulator can't hold its output voltage when the battery runs low" };
    if (/^rule:[\w-]*WAIVE/i.test(r)) return null; // exemptions for other parts
    if ((m = r.match(/^rule:([\w-]+): company rule: stock gte (\d+)/))) return { kind: "rule", text: `Below your minimum stock of ${n(m[2])} (rule ${m[1]})` };
    if ((m = r.match(/^rule:([\w-]+): company rule: .*?\((.+?)(?: \(|\)$)/))) return { kind: "rule", text: `Breaks company rule ${m[1]}: ${m[2]}` };
    if ((m = r.match(/^rule:([\w-]+)/))) return { kind: "rule", text: `Breaks company rule ${m[1]}` };
    if (/^\d+ candidates|^confirm |^on-shelf|^[A-Z]\d*: red in/.test(r)) return null;
    if (r.length > 160) return null; // agent prose, kept in details
    return { kind: "other", text: cap(r.replace(/_/g, " ")) };
  }

  const HEAD = {
    dropout: "Regulator drops out on a low battery", eol: "Obsolete part", nostock: "Out of stock", lowstock: "Not enough stock",
    nompn: "Missing part number", dup: "Duplicate line", vague: "Description too vague", lead: "Lead time too long",
    order: "Can't be ordered", rule: "Breaks a company rule", data: "BOM data problem", note: "Handling note", other: "Flagged",
  };
  const ORDER = Object.keys(HEAD);

  function firstSentence(t, max = 170) {
    const s = String(t || "").replace(/^re-scored \w+ on fresh DigiKey lookup:\s*/i, "").trim();
    const m = s.match(/^(.+?[.!?])(\s|$)/);
    const out = m ? m[1] : s;
    return out.length > max ? out.slice(0, max).replace(/\s+\S*$/, "") + "…" : out;
  }

  function numbers(s) {
    const m = String(s || "").match(/^stock (\d+), \$([\d.]+)$/);
    if (m) return `${n(m[1])} in stock · $${Number(m[2]) < 1 ? Number(m[2]).toFixed(3) : Number(m[2]).toFixed(2)} each`;
    if (/Vbat_min/.test(s)) {
      const need = s.match(/>= ([\d.]+ V)/), got = s.match(/got Vbat_min ([\d.]+ V)/);
      if (need && got) return `Needs at least ${need[1]} in, but the battery drops to ${got[1]}`;
    }
    return "";
  }

  function status(recheck) {
    const r = String(recheck || "").toLowerCase();
    if (/green|pass|approved/.test(r)) return { tone: "fixed", text: "Fixed" };
    if (/yellow/.test(r)) return { tone: "fixed", text: "Fixed" };
    if (/red|fail/.test(r)) return { tone: "bad", text: "Not fixed" };
    return { tone: "fixed", text: "Fixed" };
  }

  function sortReasons(list) { return list.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind)); }

  function fixCard(m) {
    const raw = splitReasons(m.problem);
    const why = sortReasons(raw.map(reason).filter(Boolean));
    const st = status(m.recheck);
    const proof = numbers(m.numbers);
    return {
      headline: HEAD[why[0]?.kind] || "Risky part",
      before: m.part_before || "", after: m.part_after || "",
      why: why.map((w) => w.text),
      fix: m.fix && m.fix.length > 60 ? firstSentence(m.fix) : m.part_after ? `Replaced with ${m.part_after}${m.fix && m.fix !== m.part_after ? ` (${m.fix.replace(m.part_after, "").replace(/[()]/g, "").trim()})` : ""}.` : "",
      proof: proof && !/Needs at least/.test(proof) ? `New part: ${proof}` : proof,
      status: st,
      details: { reasoning: m.fix || "", checks: raw, numbers: m.numbers || "", recheck: m.recheck || "" },
    };
  }

  function redCard(r) {
    const raw = splitReasons(r.reasons);
    const why = sortReasons(raw.map(reason).filter(Boolean));
    const prose = raw.filter((x) => x.length > 160 && !/^rule:/.test(x)).sort((a, b) => b.length - a.length)[0] || "";
    return {
      headline: HEAD[why[0]?.kind] || "Needs a decision",
      before: r.mpn, after: "",
      why: why.map((w) => w.text),
      fix: "No safe drop-in replacement found. Choose an alternative before ordering.",
      status: { tone: "warn", text: "Needs you" },
      details: { reasoning: prose, checks: raw.filter((x) => x !== prose) },
    };
  }

  function cards(view) {
    const seen = new Set();
    const fixed = (view.mistakes || []).map(fixCard).filter((c) => { const k = c.before + ">" + c.after; if (seen.has(k)) return false; seen.add(k); return true; });
    return { fixed, open: (view.still_red || []).map(redCard) };
  }

  return { cards, reason, splitReasons };
})();
