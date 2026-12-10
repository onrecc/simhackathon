// Data layer for index.html and run.html. Markup/styles are owned by the design pass (web/DESIGN.md).
//
// GET /api/run?id=ID and web/examples/<name>.json both return a RunView:
//   { id, kind: "bom"|"design", status: "queued"|"pending"|"running"|"completed"|"failed"|"cancelled"|"paused",
//     started_at, ended_at, error,
//     stages: [{ run_id, stage, status, detail, at }],   // raw stage_log rows, oldest first
//     output: null | { run_id, signoff_status, bom_csv, risk_summary, still_red, swaps,
//                      regulator_attempts, new_rules, rules_used }      // kind "design": HW Design Pipeline v2
//             | { status, summary, fixedCsv, changes, needsReview, report:{lines} } }  // kind "bom": BOM Review Stage
//
// HW.view(runView) gives the UI shape:
//   { status, done, error,
//     stages:   [{ key, label, status, tone: "ok"|"fixed"|"warn"|"bad"|"run"|"wait", summary, detail, at }],  // one per pipeline step, in order
//     mistakes: [{ part_before, part_after, problem, numbers, fix, recheck }],
//     parts:    [{ ...bom_csv columns, rating: "red"|"yellow"|"green"|"" }],   // bom: {line, designators, mpn, manufacturer, rating, was, was_rating, status}
//     lessons:  [string], signoff, still_red: [{mpn, reasons:[string]}] }
//
// BOM runs have no stage_log: their stages are estimated from elapsed time until the output arrives.
// Homepage: HW.start({bom_csv, context?, build_qty?, min_stock?}) or HW.start(specText) -> run id.
// Hooks: if the page defines window.renderRun(view, runView) it is called on every update;
// otherwise a plain fallback renders into #run.

const HW = (() => {
  const STEPS = [
    ["rules", "Company rules"],
    ["requirements", "Requirements"],
    ["architecture", "Architecture"],
    ["checkpoint_1", "Checkpoint 1: architecture"],
    ["part_selection", "Part selection"],
    ["code_checks", "Code checks"],
    ["review", "BOM risk review"],
    ["fix_loop", "Fix and re-check"],
    ["checkpoint_2", "Checkpoint 2: swaps"],
    ["signoff", "Sign-off"],
  ];
  const DONE = ["completed", "failed", "cancelled"];

  function tone(status) {
    const s = String(status || "").toLowerCase();
    if (/fail|reject|red|error/.test(s)) return "bad";
    if (/review|warn|yellow|partial|needs/.test(s)) return "warn";
    if (/running|started/.test(s)) return "run";
    if (s) return "ok";
    return "wait";
  }

  function firstSentence(text) {
    const t = String(text || "").trim();
    const m = t.match(/^(.{0,160}?[.;])\s/);
    return m ? m[1] : t.slice(0, 160);
  }

  function parseCsv(text) {
    const rows = [];
    let row = [], cell = "", q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); cell = "";
        if (row.some((x) => x !== "")) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x !== "")) rows.push(row);
    const [head = [], ...body] = rows;
    return body.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
  }

  function asArray(x) {
    if (Array.isArray(x)) return x;
    if (typeof x === "string") { try { const v = JSON.parse(x); return Array.isArray(v) ? v : []; } catch { return []; } }
    return [];
  }

  const BOM_STEPS = [
    ["lookup", "Distributor lookup", 0],
    ["score", "Risk scoring", 20],
    ["fix_loop", "Fix and re-check", 35],
    ["signoff", "Sign-off", Infinity],
  ];

  function bomView(run) {
    const done = DONE.includes(run.status);
    const out = (run.output && run.output.data) || run.output || {};
    const sum = out.summary || {};
    const lines = (out.report && out.report.lines) || [];
    const elapsed = run.started_at ? (Date.now() - Date.parse(run.started_at)) / 1000 : 0;
    const summaries = {
      lookup: `${lines.length} lines checked against live DigiKey data`,
      score: `${sum.redBefore ?? 0} red lines found`,
      fix_loop: `${sum.fixed ?? 0} fixed, ${sum.normalized ?? 0} normalized, ${sum.needs_review ?? 0} need review`,
      signoff: out.status ? `${out.status === "signed_off" ? "Signed off" : "Needs review"}: red ${sum.redBefore ?? 0} → ${sum.redAfter ?? 0}` : "",
    };
    const stages = BOM_STEPS.map(([key, label, startsAt], i) => {
      const nextAt = BOM_STEPS[i + 1] ? BOM_STEPS[i + 1][2] : Infinity;
      const ok = run.status === "completed";
      let t = "wait";
      if (ok) t = key === "score" && sum.redBefore ? "bad" : key === "signoff" && sum.redAfter ? "warn" : key === "fix_loop" && sum.needs_review ? "warn" : "ok";
      else if (done) {
        // Failed run: steps before the one that was running stay ok, that one is bad, later ones wait.
        const runningAt = run.ended_at && run.started_at ? (Date.parse(run.ended_at) - Date.parse(run.started_at)) / 1000 : 0;
        t = runningAt >= nextAt ? "ok" : runningAt >= startsAt ? "bad" : "wait";
      }
      else if (elapsed >= nextAt) t = "ok";
      else if (elapsed >= startsAt) t = "run";
      return { key, label, status: done ? run.status : "", tone: t, summary: ok ? summaries[key] : "", detail: key === "lookup" ? (out.log || []).join("\n") : "", at: null };
    });
    const mistakes = lines.filter((l) => l.before.overall === "red" && (l.status === "fixed" || l.status === "normalized")).map((l) => {
      const last = (l.attempts || [])[l.attempts.length - 1] || {};
      return {
        part_before: l.before.mpn, part_after: l.after ? l.after.mpn : "",
        problem: (l.before.problems || []).join("; ") || (l.status === "normalized" ? "MPN not as listed by the distributor" : ""),
        numbers: l.after ? `stock ${l.after.stock}${l.after.unitPrice !== undefined ? `, $${l.after.unitPrice}` : ""}` : "",
        fix: last.reason || "", recheck: l.after ? l.after.overall : "",
      };
    });
    const parts = lines.map((l) => ({
      line: l.line, designators: (l.designators || []).join(" "),
      mpn: l.after ? l.after.mpn : l.before.mpn,
      manufacturer: l.after ? l.after.manufacturer : l.before.manufacturer,
      rating: String((l.after ? l.after.overall : l.before.overall) || ""),
      was: l.after && l.after.mpn !== l.before.mpn ? l.before.mpn : "",
      was_rating: String(l.before.overall || ""),
      status: l.status,
    }));
    const still_red = asArray(out.needsReview).map((n) => ({ mpn: n.mpn, reasons: [...(n.problems || []), ...(n.why || [])].filter(Boolean) }));
    const lessons = asArray(out.report && out.report.rules).map((r) => r.reason || r.rule_id).filter(Boolean);
    return { kind: "bom", status: run.status, done, error: run.error || null, stages, mistakes, parts, lessons, signoff: out.status || "", still_red, summary: sum, fixed_csv: out.fixedCsv || "" };
  }

  function view(run) {
    if (run.kind === "bom" || String(run.id || "").startsWith("bom-")) return bomView(run);
    const rows = run.stages || [];
    const done = DONE.includes(run.status);
    const stages = STEPS.map(([key, label]) => {
      const mine = rows.filter((r) => r.stage === key);
      const last = mine[mine.length - 1];
      return {
        key, label,
        status: last ? last.status : "",
        // "fixed": an earlier attempt in this step failed (row status or a FAIL in its detail) and the step passed.
        tone: !last ? "wait"
          : tone(last.status) === "ok" && mine.some((r) => tone(r.status) === "bad" || /\bFAIL\b/.test(r.detail || "")) ? "fixed"
          : tone(last.status),
        summary: last ? firstSentence(last.detail) : "",
        detail: mine.map((r) => r.detail).join("\n"),
        at: last ? last.at : null,
      };
    });
    // The step after the last finished one is "running" while the run is live.
    if (!done) {
      const next = stages.findIndex((s) => s.tone === "wait");
      if (next >= 0) stages[next].tone = "run";
    }

    const out = (run.output && run.output.data) || run.output || {};
    const mistakes = [];
    // regulator_attempts: [{mpn, topology, pass, failures:[{rule, expected, actual, source}]}], the passing part comes later.
    const attempts = asArray(out.regulator_attempts);
    attempts.forEach((a, i) => {
      if (!a || a.pass !== false) return;
      const after = attempts.slice(i + 1).find((b) => b && b.pass);
      const f = asArray(a.failures);
      mistakes.push({
        part_before: a.mpn || "", part_after: after ? after.mpn : "",
        problem: f.map((x) => x.rule).join(", ") || "failed code check",
        numbers: f.map((x) => `needs ${x.expected}, got ${x.actual}`).join("; "),
        fix: after ? `${after.mpn}${after.topology ? ` (${after.topology})` : ""}` : "",
        recheck: after ? "passed code checks" : "",
      });
    });
    // swaps: [{refdes, from, to, verdict, reason}]
    for (const s of asArray(out.swaps)) {
      if (!s) continue;
      mistakes.push({
        part_before: s.from || "", part_after: s.to || "",
        problem: s.problem || `${s.refdes ? s.refdes + ": " : ""}red in BOM risk review`,
        numbers: s.numbers || "",
        fix: s.reason || "",
        recheck: s.verdict || "",
      });
    }

    const parts = out.bom_csv ? parseCsv(String(out.bom_csv)).map((p) => ({
      ...p, rating: String(p.rating || p.score || p.risk || p.color || "").toLowerCase(),
    })) : [];
    const lessons = asArray(out.new_rules).map((r) => typeof r === "string" ? r : r.field === "guidance" ? r.value : r.reason || r.text || r.rule_id || JSON.stringify(r));

    return { kind: "design", status: run.status, done, error: run.error || null, stages, mistakes, parts, lessons, signoff: out.signoff_status || "", still_red: asArray(out.still_red) };
  }

  async function start(req) {
    const res = await fetch("/api/run", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify(typeof req === "string" ? { spec: req } : req),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body.id;
  }

  function watch(id, onUpdate, everyMs = 2000) {
    let stop = false;
    (async function loop() {
      while (!stop) {
        try {
          const res = await fetch(`/api/run?id=${encodeURIComponent(id)}`);
          const run = await res.json();
          if (!res.ok) throw new Error(run.error || `HTTP ${res.status}`);
          onUpdate(view(run), run);
          if (DONE.includes(run.status)) return;
        } catch (e) {
          onUpdate({ status: "error", done: false, error: String(e.message || e), stages: [], mistakes: [], parts: [], lessons: [] }, null);
        }
        await new Promise((r) => setTimeout(r, everyMs));
      }
    })();
    return () => { stop = true; };
  }

  // Replays a saved finished run: stage rows appear one by one over ~totalMs.
  async function replay(name, onUpdate, totalMs = 20000) {
    const full = await (await fetch(`examples/${encodeURIComponent(name)}.json`)).json();
    if (view(full).kind === "bom") {
      // No stage rows: fake the clock so the estimated steps advance over totalMs (~60 s of run time).
      const ticks = 20, runSecs = 60;
      for (let i = 0; i < ticks; i++) {
        const started = new Date(Date.now() - (i / ticks) * runSecs * 1000).toISOString();
        const partial = { ...full, status: "running", ended_at: null, output: null, started_at: started };
        onUpdate(view(partial), partial);
        await new Promise((r) => setTimeout(r, totalMs / ticks));
      }
      onUpdate(view(full), full);
      return;
    }
    const rows = full.stages || [];
    const step = totalMs / (rows.length + 1);
    for (let i = 0; i <= rows.length; i++) {
      const partial = i < rows.length
        ? { ...full, status: "running", ended_at: null, output: null, stages: rows.slice(0, i) }
        : full;
      onUpdate(view(partial), partial);
      if (i < rows.length) await new Promise((r) => setTimeout(r, step));
    }
  }

  return { view, start, watch, replay, parseCsv };
})();

function hwRender(view, run) {
  if (typeof window.renderRun === "function") return window.renderRun(view, run);
  const el = document.getElementById("run");
  if (!el) return;
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  el.innerHTML =
    `<p>Status: <b>${esc(view.status)}</b>${view.signoff ? ` · sign-off: ${esc(view.signoff)}` : ""}${view.error ? ` · ${esc(typeof view.error === "string" ? view.error : JSON.stringify(view.error))}` : ""}</p>` +
    `<ol>${view.stages.map((s) => `<li data-tone="${s.tone}"><b>${esc(s.label)}</b> ${esc(s.status)}<br><small>${esc(s.summary)}</small></li>`).join("")}</ol>` +
    (view.mistakes.length ? `<h3>Caught</h3><ul>${view.mistakes.map((m) => `<li>${esc(m.part_before)} → ${esc(m.part_after)}: ${esc(m.problem)} ${esc(m.numbers)}</li>`).join("")}</ul>` : "") +
    (view.lessons.length ? `<h3>Lessons</h3><ul>${view.lessons.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : "");
}

document.addEventListener("DOMContentLoaded", () => {
  const form = document.getElementById("bar");
  if (form) {
    const q = document.getElementById("q");
    const go = document.getElementById("go");
    const file = document.getElementById("file");
    const looksLikeCsv = (t) => t.includes("\n") && /[,;\t]/.test(t.split("\n")[0]);
    let sampleBom = null; // text of a clicked sample BOM

    document.querySelectorAll("#ex .list button").forEach((b) =>
      b.addEventListener("click", async () => {
        if (b.dataset.bom) {
          const res = await fetch(b.dataset.bom);
          sampleBom = res.ok ? await res.text() : null;
          if (file) file.value = "";
          form.dispatchEvent(new CustomEvent("hw:bom", { detail: { name: b.dataset.bom.split("/").pop(), text: sampleBom } }));
          if (b.dataset.context && !q.value) q.value = b.dataset.context;
        } else {
          q.value = b.dataset.spec || b.textContent.trim();
        }
        q.focus();
      }));
    if (file) file.addEventListener("change", () => {
      sampleBom = null;
      if (file.files[0]) form.dispatchEvent(new CustomEvent("hw:bom", { detail: { name: file.files[0].name, text: null } }));
    });

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = q.value.trim();
      let bom = sampleBom;
      if (file && file.files[0]) bom = await file.files[0].text();
      let req;
      if (bom) req = { bom_csv: bom, context: text };
      else if (looksLikeCsv(text)) req = { bom_csv: text };
      else {
        form.dispatchEvent(new CustomEvent("hw:error", { detail: "Upload or paste a BOM (CSV with a header row)." }));
        if (!form.dataset.quietErrors) alert("Upload or paste a BOM (CSV with a header row).");
        return;
      }
      const ms = document.getElementById("min-stock");
      if (ms && ms.value !== "") req.min_stock = Number(ms.value);
      go.disabled = true;
      try {
        const id = await HW.start(req);
        if (window.hwLeave) await window.hwLeave();
        location.href = `run.html?id=${encodeURIComponent(id)}`;
      } catch (err) {
        go.disabled = false;
        const msg = `Could not start the check: ${err.message}`;
        form.dispatchEvent(new CustomEvent("hw:error", { detail: msg }));
        if (!form.dataset.quietErrors) alert(msg);
      }
    });
  }

  if (document.getElementById("run")) {
    const p = new URLSearchParams(location.search);
    if (p.get("example")) HW.replay(p.get("example"), hwRender);
    else if (p.get("id")) HW.watch(p.get("id"), hwRender);
  }
});
