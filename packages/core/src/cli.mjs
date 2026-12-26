#!/usr/bin/env node
// Eventmere CLI: scenario runner (local/CI) and MCP stdio server.
// Usage:
//   eventmere scenario <file.yaml> --target <url> --probe <url> [--junit out.xml]
//   eventmere simulate <file.yaml>
//   eventmere mcp   (token via EVENTMERE_MCP_TOKEN, hash via EVENTMERE_MCP_TOKEN_HASH)
import { readFile, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { parseScenarioYaml, runSimulation, runScenarioAgainstTarget, toJUnitXml, agentCallbackPack } from "./scenario.mjs";
import { createMcpHandler } from "./platform.mjs";
import { createMemoryDeliveryStore } from "./delivery.mjs";
import { createMemoryEventStore } from "./ingest.mjs";

const [command, file, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i === -1 ? undefined : rest[i + 1]; };

if (command === "simulate") {
  const scenario = parseScenarioYaml(await readFile(file, "utf8"));
  const result = runSimulation(scenario);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.passed ? 0 : 1);
} else if (command === "scenario") {
  const scenario = parseScenarioYaml(await readFile(file, "utf8"));
  const result = await runScenarioAgainstTarget(scenario, {
    targetUrl: flag("--target"), probeUrl: flag("--probe"), secret: process.env.EVENTMERE_TARGET_SECRET });
  console.log(JSON.stringify(result, null, 2));
  if (flag("--junit")) await writeFile(flag("--junit"), toJUnitXml([result]));
  process.exit(result.exitCode);
} else if (command === "mcp") {
  const handler = createMcpHandler({ eventStore: createMemoryEventStore(),
    deliveryStore: createMemoryDeliveryStore(), runSimulation, pack: agentCallbackPack,
    tokenRecord: { hash: process.env.EVENTMERE_MCP_TOKEN_HASH ?? "", scopes: ["read", "simulate"],
      expiresAt: Date.now() + 365 * 24 * 3600_000, revokedAt: null } });
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const response = await handler(JSON.parse(line), { token: process.env.EVENTMERE_MCP_TOKEN });
    process.stdout.write(JSON.stringify(response) + "\n");
  }
} else {
  console.error("Usage: eventmere <simulate|scenario|mcp> ...");
  process.exit(2);
}
