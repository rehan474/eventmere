// Hosted sandbox (Vercel serverless function). Stateless by design: it runs
// the agent-callback pack through the shared core and returns observed-count
// verdicts. No database, no outbound calls, no user data stored, no target
// URL accepted (so it can never be used as an SSRF relay). Sample data only;
// this is a demo sandbox, not the self-hosted product.
import { agentCallbackPack, runSimulation } from "../core/scenario.mjs";

const MAX_BODY = 8192;

export function runSandbox(body = {}) {
  const pack = body.scenario
    ? agentCallbackPack.filter((s) => s.name === body.scenario)
    : agentCallbackPack;
  if (pack.length === 0) return { status: 400, json: { error: "unknown scenario",
    scenarios: agentCallbackPack.map((s) => s.name) } };
  const results = pack.map((s) => {
    const r = runSimulation(s);
    return { name: r.name, passed: r.passed, markers: r.markers,
      assertions: r.assertions, semantics: r.semantics };
  });
  return { status: 200, json: { sandbox: "stateless-demo", sampleData: true,
    stored: false, outbound: false, semantics: "observed-count",
    passed: results.every((r) => r.passed), results } };
}

export default async function handler(req, res) {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  if (req.method === "GET") {
    const { status, json } = runSandbox();
    return res.status(status).json(json);
  }
  if (req.method !== "POST") return res.status(405).json({ error: "GET or POST only" });
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) return res.status(413).json({ error: "body too large" });
  }
  let body = {};
  try { body = raw ? JSON.parse(raw) : {}; }
  catch { return res.status(400).json({ error: "invalid JSON" }); }
  if (body.targetUrl || body.probeUrl || body.url)
    return res.status(400).json({ error: "sandbox never calls user URLs; run the scenario runner locally for that" });
  const { status, json } = runSandbox(body);
  return res.status(status).json(json);
}
