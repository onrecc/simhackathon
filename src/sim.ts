// Minimal client for running a *deployed* Sim workflow over HTTP.
// Docs: https://docs.sim.ai/api-reference/getting-started

export interface SimRun {
  runId: string;
  workflowId: string;
  status: string; // "completed" | "failed" | "cancelled" | "paused" | ...
  output: unknown;
  blockOutputs?: unknown;
  error?: unknown;
  durationMs?: number;
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing ${name} - copy .env.example to .env and fill it in`);
  return v;
}

/** Run a deployed Sim workflow synchronously. `input` keys = the Start block's field names. */
export async function runWorkflow(
  input: Record<string, unknown>,
  workflowId = env("SIM_WORKFLOW_ID"),
): Promise<SimRun> {
  const base = process.env.SIM_BASE_URL ?? "https://www.sim.ai";
  const res = await fetch(`${base}/api/v2/workflows/${workflowId}/execute`, {
    method: "POST",
    headers: { "X-API-Key": env("SIM_API_KEY"), "Content-Type": "application/json" },
    body: JSON.stringify({ input }),
  });
  const body = (await res.json()) as { data?: SimRun; error?: { code: string; message: string } };
  if (!res.ok || !body.data) {
    throw new Error(`Sim ${res.status}: ${body.error?.message ?? JSON.stringify(body)}`);
  }
  // A 2xx can still carry a failed run.
  if (body.data.status !== "completed") {
    throw new Error(`Sim run ${body.data.runId} ${body.data.status}: ${JSON.stringify(body.data.error)}`);
  }
  return body.data;
}
