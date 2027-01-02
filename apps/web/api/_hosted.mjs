// Hosted Eventmere instance (free tier): Vercel functions + Supabase
// PostgreSQL. Everything is env-configured and off by default: without
// DATABASE_URL and the source/destination secrets, the hosted endpoints
// report "not-configured" and store nothing. Secrets are never returned,
// logged, or written to the database (only a SHA-256 hash of the source
// secret is kept, to satisfy the sources table without storing the secret).
import { lookup } from "node:dns/promises";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { ingestEvent } from "../core/ingest.mjs";
import { runWorkerOnce } from "../core/delivery.mjs";
import {
  createPostgresDeliveryStore,
  createPostgresEventStore,
} from "../core/postgres.mjs";

export const hostedTables = [
  "sources", "events", "destinations", "deliveries", "attempts",
  "scenarios", "circuit_states", "api_tokens", "sessions",
  "passkey_credentials", "audit_log",
];

let poolPromise = null;
export async function getPool(databaseUrl) {
  if (!poolPromise) {
    poolPromise = import("pg").then(({ default: pg }) => new pg.Pool({
      connectionString: databaseUrl,
      max: 1,
      // Supabase pooler presents a public CA chain; keep verification on
      // unless the operator explicitly opts out for a local database.
      ssl: /localhost|127\.0\.0\.1/.test(databaseUrl)
        ? false
        : { rejectUnauthorized: true },
    }));
  }
  return poolPromise;
}

export function hostedConfig(env = process.env) {
  return {
    databaseUrl: env.DATABASE_URL || "",
    sourceId: env.EVENTMERE_SOURCE_ID || "hosted",
    preset: env.EVENTMERE_SOURCE_PRESET || "standard-webhooks",
    sourceSecret: env.EVENTMERE_SOURCE_SECRET || "",
    destinationId: env.EVENTMERE_DESTINATION_ID || "hosted-handler",
    destinationUrl: env.EVENTMERE_DESTINATION_URL || "",
    signingSecret: env.EVENTMERE_SIGNING_SECRET || "",
    workerSecret: env.EVENTMERE_WORKER_SECRET || env.CRON_SECRET || "",
  };
}

function secretMatches(presented, expected) {
  if (!presented || !expected) return false;
  const a = Buffer.from(String(presented));
  const b = Buffer.from(String(expected));
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function runHostedHealth({ config, client }) {
  if (!config.databaseUrl && !client) {
    return { status: 200, json: { ok: true, hosted: false,
      database: "not-configured", semantics: "observed-count" } };
  }
  try {
    const db = client ?? (await getPool(config.databaseUrl));
    const r = await db.query(
      `SELECT count(*)::int AS n FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1)`,
      [hostedTables],
    );
    const tables = r.rows[0]?.n ?? 0;
    return { status: tables === hostedTables.length ? 200 : 503,
      json: { ok: tables === hostedTables.length, hosted: true,
        database: "connected", tables: `${tables}/${hostedTables.length}`,
        semantics: "observed-count" } };
  } catch {
    return { status: 503, json: { ok: false, hosted: true,
      database: "unreachable", semantics: "observed-count" } };
  }
}

async function ensureSourceAndDestination(db, config) {
  const secretHash = createHash("sha256").update(config.sourceSecret).digest();
  await db.query(
    `INSERT INTO sources (id, name, preset, secret_encrypted)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (id) DO UPDATE SET preset = EXCLUDED.preset,
       secret_encrypted = EXCLUDED.secret_encrypted`,
    [config.sourceId, "Hosted source", config.preset, secretHash],
  );
  await db.query(
    `INSERT INTO destinations (id, url) VALUES ($1,$2)
     ON CONFLICT (id) DO UPDATE SET url = EXCLUDED.url, disabled = false`,
    [config.destinationId, config.destinationUrl],
  );
}

export async function handleHostedIngest(
  { config, client, headers, rawBody, nowSeconds },
) {
  if (!config.sourceSecret || !config.destinationUrl ||
      (!config.databaseUrl && !client)) {
    return { status: 503, json: { error: "hosted ingest is not configured" } };
  }
  const db = client ?? (await getPool(config.databaseUrl));
  await ensureSourceAndDestination(db, config);
  const result = await ingestEvent({
    sourceId: config.sourceId,
    preset: config.preset,
    secret: config.sourceSecret,
    headers,
    rawBody,
    store: createPostgresEventStore(db),
    ...(nowSeconds ? { nowSeconds } : {}),
  });
  if (!result.accepted) {
    return { status: result.status,
      json: { accepted: false, verdict: result.verdict } };
  }
  let deliveryId = null;
  if (!result.duplicate) {
    const deliveries = createPostgresDeliveryStore(db);
    const queued = await deliveries.enqueue({
      id: `dlv_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
      eventId: result.event.id,
      destinationId: config.destinationId,
    });
    deliveryId = queued.id;
  }
  return { status: result.status, json: {
    accepted: true,
    duplicate: result.duplicate,
    eventId: result.event.id,
    deliveryId,
    semantics: "observed-count",
  } };
}

export async function resolveAll(hostname) {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

export async function runHostedWorkerTick(
  { config, client, authorization, fetchImpl = fetch, resolve = resolveAll,
    maxDeliveries = 5 },
) {
  const presented = String(authorization ?? "").replace(/^Bearer\s+/i, "");
  if (!secretMatches(presented, config.workerSecret)) {
    return { status: 401, json: { error: "unauthorized" } };
  }
  if (!config.databaseUrl && !client) {
    return { status: 503, json: { error: "hosted worker is not configured" } };
  }
  const db = client ?? (await getPool(config.databaseUrl));
  const store = createPostgresDeliveryStore(db);
  const outcomes = [];
  for (let i = 0; i < Math.min(Math.max(1, maxDeliveries), 20); i += 1) {
    const { worked, delivery, result } = await runWorkerOnce(store, {
      fetchImpl,
      resolve,
      secret: config.signingSecret || undefined,
    });
    if (!worked) break;
    outcomes.push({ deliveryId: delivery.id, status: result.status });
  }
  return { status: 200, json: { worked: outcomes.length, outcomes,
    semantics: "observed-count" } };
}

export function sendJson(res, { status, json }) {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  return res.status(status).json(json);
}

export async function readRawBody(req, maxBytes = 256 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) return null;
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

// Signed end-to-end self-test. Uses a fixed event id, so repeat calls are
// absorbed as duplicates and cannot spam the database: at most one test
// event and one delivery to the configured destination ever exist.
// Secrets are used internally only and never returned.
export async function runHostedSelfTest({ config, client, fetchImpl = fetch, resolve = resolveAll }) {
  if (!config.sourceSecret || !config.destinationUrl || !config.workerSecret ||
      (!config.databaseUrl && !client)) {
    return { status: 503, json: { ok: false, error: "hosted instance is not configured" } };
  }
  if (config.preset !== "standard-webhooks") {
    return { status: 501, json: { ok: false, error: "self-test supports standard-webhooks preset" } };
  }
  const { createHmac } = await import("node:crypto");
  const id = "msg_selftest_v1";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const rawBody = Buffer.from(JSON.stringify({
    type: "eventmere.e2e.test", data: { note: "hosted end-to-end proof" },
  }));
  const key = Buffer.from(config.sourceSecret.replace(/^whsec_/, ""), "base64");
  const signature = "v1," + createHmac("sha256", key)
    .update(`${id}.${timestamp}.`).update(rawBody).digest("base64");
  const headers = {
    "webhook-id": id, "webhook-timestamp": timestamp,
    "webhook-signature": signature,
  };
  const first = await handleHostedIngest({ config, client, headers, rawBody });
  const duplicate = await handleHostedIngest({ config, client, headers, rawBody });
  const tampered = await handleHostedIngest({ config, client,
    headers: { ...headers, "webhook-signature": "v1," + Buffer.alloc(32).toString("base64") },
    rawBody });
  const unauthTick = await runHostedWorkerTick({ config, client,
    authorization: "", fetchImpl, resolve });
  const tick = await runHostedWorkerTick({ config, client,
    authorization: `Bearer ${config.workerSecret}`, fetchImpl, resolve });
  let delivery = null;
  try {
    const db = client ?? (await getPool(config.databaseUrl));
    const r = await db.query(
      `SELECT d.status, count(a.id)::int AS attempts
       FROM deliveries d LEFT JOIN attempts a ON a.delivery_id = d.id
       WHERE d.event_id = $1 GROUP BY d.status, d.created_at
       ORDER BY d.created_at DESC LIMIT 1`,
      [first.json.eventId ?? duplicate.json.eventId],
    );
    if (r.rows[0]) delivery = { status: r.rows[0].status, attempts: r.rows[0].attempts };
  } catch { delivery = null; }
  const ok = [202, 200].includes(first.status) &&
    duplicate.status === 200 && duplicate.json.duplicate === true &&
    tampered.status === 401 && unauthTick.status === 401 &&
    tick.status === 200;
  return { status: ok ? 200 : 500, json: {
    ok,
    ingest: { status: first.status, duplicate: first.json.duplicate ?? null,
      deliveryQueued: Boolean(first.json.deliveryId) },
    duplicate: { status: duplicate.status, absorbed: duplicate.json.duplicate === true },
    tampered: { status: tampered.status },
    workerTickUnauthenticated: { status: unauthTick.status },
    workerTick: { status: tick.status, worked: tick.json.worked ?? null,
      outcomes: tick.json.outcomes ?? [] },
    delivery,
    semantics: "observed-count",
  } };
}
