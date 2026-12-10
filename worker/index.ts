// API for the web front-end. Static files in web/ are served by the assets binding.
//   POST /api/run        {bom_csv, context?, build_qty?} -> {id}   (id starts "bom-")
//                        {spec, build_qty?, seed_regulator?} -> {id}
//   Both start ONE workflow, HW Agent (spec or BOM) (AGENT_WORKFLOW_ID, sim/hw-agent): it runs
//   BOM Review Stage for bom_csv and HW Design Pipeline v2 for spec_text, and replies with that child's output + mode.
//   GET  /api/run?id=ID  -> RunView (see web/app.js header)

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  SIM_API_KEY: string;
  SIM_BASE_URL: string;
  SIM_WORKSPACE_ID: string;
  SIM_WORKFLOW_ID: string;
  BOM_WORKFLOW_ID: string;
  AGENT_WORKFLOW_ID: string;
  SIM_RUN_SOURCE: string;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

async function sim(env: Env, path: string, init: RequestInit = {}) {
  const res = await fetch(`${env.SIM_BASE_URL}${path}`, {
    ...init,
    headers: { "X-API-Key": env.SIM_API_KEY, "Content-Type": "application/json", ...init.headers },
  });
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(`Sim ${res.status}: ${body?.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
  return body;
}

// Runs started before the switch to HW Agent live under the old direct workflows.
const legacyWorkflowFor = (id: string, env: Env) => (id.startsWith("bom-") ? env.BOM_WORKFLOW_ID : env.SIM_WORKFLOW_ID);

async function execute(env: Env, id: string, input: Record<string, unknown>) {
  const body =
    env.SIM_RUN_SOURCE === "draft"
      ? { input, run: { source: "draft" }, waitTimeoutSeconds: 1 }
      : { input, async: true };
  const r = await sim(env, `/api/v2/workflows/${env.AGENT_WORKFLOW_ID}/execute`, {
    method: "POST",
    headers: { "X-Run-Id": id },
    body: JSON.stringify(body),
  });
  return json({ id: r?.data?.runId ?? id });
}

// Overrides the company stock rule (R1 "stock gte N") for this run.
const minStock = (v: unknown) => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? { min_stock: Math.round(n) } : {};
};

async function startRun(req: Request, env: Env) {
  const b = (await req.json().catch(() => ({}))) as any;
  if (b.bom_csv !== undefined) {
    const bom = String(b.bom_csv).trim();
    if (bom.length < 10 || bom.length > 100_000 || !bom.includes("\n")) return json({ error: "BOM must be a CSV with a header row and at least one line" }, 400);
    const id = `bom-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`;
    // context is not a BOM Review Stage input yet; kept off the request so Sim doesn't reject it.
    return execute(env, id, { bom_csv: bom, build_qty: Number(b.build_qty) || 100, ...minStock(b.min_stock) });
  }
  const spec = String(b.spec ?? "").trim();
  if (spec.length < 5 || spec.length > 4000) return json({ error: "spec must be 5-4000 characters" }, 400);

  // Same id for Sim's run and the pipeline's stage_log rows (init-run.js uses start.run_id when given).
  const id = `web-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 6)}`;
  const input: Record<string, unknown> = {
    spec_text: spec,
    build_qty: Number(b.build_qty) || 10,
    max_retries: 3,
    unattended: true,
    final_review: false, // true would pause needs_review runs for a human
    case_label: "web",
    run_id: id,
    ...minStock(b.min_stock),
  };
  if (b.seed_regulator) input.seed_regulator = String(b.seed_regulator);
  return execute(env, id, input);
}

async function stageRows(env: Env, runId: string) {
  const r = await sim(env, `/api/v2/tables/stage_log/query`, {
    method: "POST",
    body: JSON.stringify({
      workspaceId: env.SIM_WORKSPACE_ID,
      predicate: { field: "run_id", op: "eq", value: runId },
      sort: [{ field: "createdAt", direction: "asc" }],
      limit: 0,
    }),
  });
  return ((r?.data ?? []) as any[]).map((row) => ({ ...row.data, at: row.createdAt }));
}

async function getRun(id: string, env: Env) {
  const path = (wf: string) => `/api/v2/workflows/${wf}/runs/${encodeURIComponent(id)}?includeOutput=true`;
  const r = await sim(env, path(env.AGENT_WORKFLOW_ID)).catch(() => sim(env, path(legacyWorkflowFor(id, env))));
  const run = r?.data ?? {};
  // The Response block arrives wrapped as {data, status, headers}.
  const output = run.status === "completed" ? run.output?.data ?? run.output ?? null : null;
  // Fallback until the workflow honours start.run_id: the pipeline's own id arrives with the output.
  const kind = id.startsWith("bom-") ? "bom" : "design";
  // The BOM Review Stage writes no stage_log rows; app.js derives its steps from the output.
  let stages = kind === "bom" ? [] : await stageRows(env, id);
  if (!stages.length && output?.run_id) stages = await stageRows(env, output.run_id);
  return json({
    id,
    kind,
    status: run.status ?? "unknown",
    started_at: run.startedAt ?? null,
    ended_at: run.endedAt ?? null,
    stages,
    output,
    error: run.error ?? null,
  });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(req);
    try {
      if (url.pathname === "/api/run" && req.method === "POST") return await startRun(req, env);
      if (url.pathname === "/api/run" && req.method === "GET") {
        const id = url.searchParams.get("id");
        if (!id || !/^[A-Za-z0-9._:-]{1,128}$/.test(id)) return json({ error: "bad id" }, 400);
        return await getRun(id, env);
      }
      if (url.pathname === "/api/health") return json({ ok: true, source: env.SIM_RUN_SOURCE, key: !!env.SIM_API_KEY });
      return json({ error: "not found" }, 404);
    } catch (e) {
      return json({ error: String((e as Error).message ?? e) }, 502);
    }
  },
};
