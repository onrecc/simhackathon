// API for the web front-end. Static files in web/ are served by the assets binding.
//   POST /api/run        {spec, build_qty?, seed_regulator?} -> {id}
//   GET  /api/run?id=ID  -> RunView (see web/app.js header)

interface Env {
  ASSETS: { fetch(req: Request): Promise<Response> };
  SIM_API_KEY: string;
  SIM_BASE_URL: string;
  SIM_WORKSPACE_ID: string;
  SIM_WORKFLOW_ID: string;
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

async function startRun(req: Request, env: Env) {
  const b = (await req.json().catch(() => ({}))) as any;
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
  };
  if (b.seed_regulator) input.seed_regulator = String(b.seed_regulator);

  const body =
    env.SIM_RUN_SOURCE === "draft"
      ? { input, run: { source: "draft" }, waitTimeoutSeconds: 1 }
      : { input, async: true };
  const r = await sim(env, `/api/v2/workflows/${env.SIM_WORKFLOW_ID}/execute`, {
    method: "POST",
    headers: { "X-Run-Id": id },
    body: JSON.stringify(body),
  });
  return json({ id: r?.data?.runId ?? id });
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
  const r = await sim(env, `/api/v2/workflows/${env.SIM_WORKFLOW_ID}/runs/${encodeURIComponent(id)}?includeOutput=true`);
  const run = r?.data ?? {};
  // The Response block arrives wrapped as {data, status, headers}.
  const output = run.status === "completed" ? run.output?.data ?? run.output ?? null : null;
  // Fallback until the workflow honours start.run_id: the pipeline's own id arrives with the output.
  let stages = await stageRows(env, id);
  if (!stages.length && output?.run_id) stages = await stageRows(env, output.run_id);
  return json({
    id,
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
