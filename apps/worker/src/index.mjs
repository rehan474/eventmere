// Eventmere worker: leased delivery loop with SSRF-safe DNS validation.
// With DATABASE_URL set it claims deliveries from PostgreSQL (Supabase in
// the hosted free tier); without it, it runs the in-memory store for
// local/demo runs. When PORT is set (Render web service), it also serves
// a tiny /healthz endpoint so the free web-service tier can host it.
import { lookup } from "node:dns/promises";
import { createServer } from "node:http";
import { createMemoryDeliveryStore, runWorkerOnce } from "../../../packages/core/src/delivery.mjs";
import { createPostgresDeliveryStore } from "../../../packages/db/src/postgres.mjs";

export async function resolveAll(hostname) {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

export async function createWorkerStore(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl) return { store: createMemoryDeliveryStore(), kind: "in-memory" };
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 2,
    ssl: /localhost|127\.0\.0\.1/.test(databaseUrl)
      ? false
      : { rejectUnauthorized: true },
  });
  return { store: createPostgresDeliveryStore(pool), kind: "postgresql", pool };
}

export function createHealthServer(kind) {
  return createServer((req, res) => {
    if (req.method === "GET" && (req.url === "/healthz" || req.url === "/")) {
      res.writeHead(200, { "content-type": "application/json",
        "cache-control": "no-store" });
      return res.end(JSON.stringify({ ok: true, worker: kind,
        semantics: "observed-count" }));
    }
    res.writeHead(404, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: "not found" }));
  });
}

export async function runWorker({ store = createMemoryDeliveryStore(), intervalMs = 1000, signal, secret } = {}) {
  while (!signal?.aborted) {
    const { worked } = await runWorkerOnce(store, { fetchImpl: fetch, resolve: resolveAll, secret });
    if (!worked) await new Promise((r) => setTimeout(r, intervalMs));
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { store, kind } = await createWorkerStore();
  const port = Number(process.env.PORT || 0);
  if (port > 0) {
    createHealthServer(kind).listen(port, () =>
      console.log(`Eventmere worker health endpoint on :${port}`));
  }
  console.log(`Eventmere worker running (${kind} store).`);
  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  process.on("SIGTERM", () => controller.abort());
  await runWorker({ store, signal: controller.signal,
    secret: process.env.EVENTMERE_SIGNING_SECRET });
}
