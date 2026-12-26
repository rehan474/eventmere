// Sample handler + probe contract for scenario CI runs.
//   node examples/sample-handler.mjs   (PORT env, default 8787)
//   POST /hook   receives scenario steps
//   GET  /probe  returns {"markers": {...}} observed counts
import { createServer } from "node:http";
import { createSampleHandler } from "../packages/core/src/scenario.mjs";

const handler = createSampleHandler();
const server = createServer(async (req, res) => {
  if (req.url === "/probe") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ markers: handler.markers() }));
  }
  if (req.url === "/hook" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const { step } = JSON.parse(body || "{}");
    const result = handler.handle(step ?? {});
    res.writeHead(result.accepted ? 202 : 200, { "content-type": "application/json" });
    return res.end(JSON.stringify(result));
  }
  res.writeHead(404).end();
});
server.listen(process.env.PORT ?? 8787, () => console.log(`sample handler on :${process.env.PORT ?? 8787}`));
