import { hostedConfig, runHostedSelfTest, sendJson } from "./_hosted.mjs";

export default async function handler(req, res) {
  if (req.method !== "POST" && req.method !== "GET") {
    return sendJson(res, { status: 405, json: { error: "method not allowed" } });
  }
  return sendJson(res, await runHostedSelfTest({ config: hostedConfig() }));
}
