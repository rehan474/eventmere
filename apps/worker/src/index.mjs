// Eventmere worker: leased delivery loop with SSRF-safe DNS validation.
// Store is injected; the in-memory store is for local/demo runs, the
// PostgreSQL store must honour packages/db/schema.sql + claim contract.
import { lookup } from "node:dns/promises";
import { createMemoryDeliveryStore, runWorkerOnce } from "../../../packages/core/src/delivery.mjs";

export async function resolveAll(hostname) {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

export async function runWorker({ store = createMemoryDeliveryStore(), intervalMs = 1000, signal, secret } = {}) {
  while (!signal?.aborted) {
    const { worked } = await runWorkerOnce(store, { fetchImpl: fetch, resolve: resolveAll, secret });
    if (!worked) await new Promise((r) => setTimeout(r, intervalMs));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  console.log("Eventmere worker running (in-memory store; see packages/db/schema.sql for the Postgres store).");
  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  process.on("SIGTERM", () => controller.abort());
  await runWorker({ signal: controller.signal, secret: process.env.EVENTMERE_SIGNING_SECRET });
}
