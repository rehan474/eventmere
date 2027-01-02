// Hosted worker tick: one bounded delivery pass over the PostgreSQL
// leased queue. Requires Authorization: Bearer <EVENTMERE_WORKER_SECRET>
// (or Vercel Cron's CRON_SECRET). SSRF-safe destination checks run inside
// the shared delivery core; redirects are never followed.
import { hostedConfig, runHostedWorkerTick, sendJson } from "./_hosted.mjs";

export default async function handler(req, res) {
  if (req.method !== "POST" && req.method !== "GET") {
    return sendJson(res, { status: 405, json: { error: "GET or POST only" } });
  }
  try {
    return sendJson(res, await runHostedWorkerTick({
      config: hostedConfig(),
      authorization: req.headers.authorization,
    }));
  } catch {
    return sendJson(res, { status: 503, json: { error: "hosted worker unavailable" } });
  }
}
