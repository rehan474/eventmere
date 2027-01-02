// Hosted health: reports database connection + schema presence only.
// Never returns secrets, connection strings, or row data.
import { hostedConfig, runHostedHealth, sendJson } from "./_hosted.mjs";

export default async function handler(req, res) {
  if (req.method !== "GET") return sendJson(res, { status: 405, json: { error: "GET only" } });
  return sendJson(res, await runHostedHealth({ config: hostedConfig() }));
}
