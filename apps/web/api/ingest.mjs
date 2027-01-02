// Hosted ingest: verify signature over raw bytes, store once in
// PostgreSQL (duplicates absorbed), queue one delivery for the configured
// destination. Off (503) until the hosted env vars are set.
import {
  handleHostedIngest, hostedConfig, readRawBody, sendJson,
} from "./_hosted.mjs";

export default async function handler(req, res) {
  if (req.method !== "POST") return sendJson(res, { status: 405, json: { error: "POST only" } });
  const rawBody = await readRawBody(req);
  if (rawBody === null) return sendJson(res, { status: 413, json: { error: "payload too large" } });
  try {
    return sendJson(res, await handleHostedIngest({
      config: hostedConfig(), headers: req.headers, rawBody,
    }));
  } catch {
    return sendJson(res, { status: 503, json: { error: "hosted ingest unavailable" } });
  }
}
