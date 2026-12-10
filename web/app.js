// Data layer for index.html and run.html. Markup/styles are owned by the design pass (web/DESIGN.md).
//
// GET /api/run?id=ID and web/examples/<name>.json both return a RunView:
//   { id, status: "queued"|"pending"|"running"|"completed"|"failed"|"cancelled"|"paused",
//     started_at, ended_at, error,
//     stages: [{ run_id, stage, status, detail, at }],   // raw stage_log rows, oldest first
//     output: null | { run_id, signoff_status, bom_csv, risk_summary, still_red, swaps,
//                      regulator_attempts, new_rules, rules_used } }   // the workflow's Response block
//
// HW.view(runView) gives the UI shape:
//   { status, done, error,
//     stages:   [{ key, label, status, tone: "ok"|"fixed"|"warn"|"bad"|"run"|"wait", summary, detail, at }],  // one per pipeline step, in order
//     mistakes: [{ part_before, part_after, problem, numbers, fix, recheck }],
//     parts:    [{ ...bom_csv columns, rating: "red"|"yellow"|"green"|"" }],
//     lessons:  [string], signoff, still_red: [{mpn, reasons:[string]}] }
//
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

  function view(run) {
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

    return { status: run.status, done, error: run.error || null, stages, mistakes, parts, lessons, signoff: out.signoff_status || "", still_red: asArray(out.still_red) };
  }

  async function start(spec) {
    const res = await fetch("/api/run", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ spec }),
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
    document.querySelectorAll("#ex .list button").forEach((b) =>
      b.addEventListener("click", () => { q.value = b.dataset.spec || b.textContent.trim(); q.focus(); }));
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const spec = q.value.trim();
      if (!spec) return;
      go.disabled = true;
      try {
        location.href = `run.html?id=${encodeURIComponent(await HW.start(spec))}`;
      } catch (err) {
        go.disabled = false;
        alert(`Could not start the run: ${err.message}`);
      }
    });
  }

  if (document.getElementById("run")) {
    const p = new URLSearchParams(location.search);
    if (p.get("example")) HW.replay(p.get("example"), hwRender);
    else if (p.get("id")) HW.watch(p.get("id"), hwRender);
  }
});
