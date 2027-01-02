import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  handleHostedIngest,
  hostedConfig,
  runHostedHealth,
  runHostedWorkerTick,
} from "../../../apps/web/api/_hosted.mjs";

const NOW = 1_800_000_000;
const BODY = JSON.stringify({ id: "evt_123", type: "job.completed" });
const SECRET = "whsec_" + Buffer.from("topsecret").toString("base64");

function signedHeaders(body = BODY) {
  const key = Buffer.from(SECRET.slice(6), "base64");
  const sig = createHmac("sha256", key)
    .update(`msg_1.${NOW}.${body}`).digest("base64");
  return {
    "webhook-id": "msg_1",
    "webhook-timestamp": String(NOW),
    "webhook-signature": `v1,${sig}`,
  };
}

function config(overrides = {}) {
  return {
    ...hostedConfig({}),
    databaseUrl: "postgres://example.invalid/eventmere",
    sourceSecret: SECRET,
    destinationUrl: "https://handler.example/hook",
    workerSecret: "worker-secret",
    ...overrides,
  };
}

// Stateful fake pg client covering exactly the hosted queries.
function fakeDb() {
  const state = { eventRow: null, deliveryRow: null, claimed: false,
    attempts: [], queries: [] };
  const delivery = () => ({
    id: state.deliveryRow.id, event_id: state.eventRow.id,
    destination_id: "hosted-handler", replay_of: null,
    status: state.deliveryRow.status, attempt: state.deliveryRow.attempt,
    next_attempt_at: new Date(0), lease_expires_at: null,
    last_error: null, created_at: new Date(0),
    url: "https://handler.example/hook", payload: Buffer.from(BODY),
  });
  return {
    state,
    async query(sql, params = []) {
      state.queries.push(sql);
      if (sql.includes("information_schema.tables"))
        return { rows: [{ n: 11 }], rowCount: 1 };
      if (sql.includes("INSERT INTO sources") ||
          sql.includes("INSERT INTO destinations") ||
          sql.includes("INSERT INTO circuit_states"))
        return { rows: [], rowCount: 1 };
      if (sql.includes("INSERT INTO events")) {
        if (state.eventRow) return { rows: [], rowCount: 0 };
        state.eventRow = { id: params[0], source_id: params[1],
          dedupe_key: params[2], payload: params[3],
          payload_bytes: params[4], verdict: JSON.parse(params[5]),
          received_at: new Date(NOW * 1000) };
        return { rows: [state.eventRow], rowCount: 1 };
      }
      if (sql.includes("FROM events WHERE source_id"))
        return { rows: [state.eventRow], rowCount: 1 };
      if (sql.includes("INSERT INTO deliveries")) {
        state.deliveryRow = { id: params[0], status: "pending", attempt: 0 };
        return { rows: [delivery()], rowCount: 1 };
      }
      if (sql.includes("lease_expires_at <= now()"))
        return { rows: [], rowCount: 0 };
      if (sql.includes("SET status='claimed'")) {
        if (!state.deliveryRow || state.claimed)
          return { rows: [], rowCount: 0 };
        state.claimed = true;
        state.deliveryRow.status = "claimed";
        return { rows: [delivery()], rowCount: 1 };
      }
      if (sql.includes("JOIN destinations"))
        return { rows: [delivery()], rowCount: 1 };
      if (sql.includes("SET status='delivering'")) {
        state.deliveryRow.status = "delivering";
        state.deliveryRow.attempt += 1;
        return { rows: [delivery()], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO attempts")) {
        state.attempts.push(params);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SET status=$2")) {
        state.deliveryRow.status = params[1];
        return { rows: [delivery()], rowCount: 1 };
      }
      throw new Error(`unexpected query: ${sql.slice(0, 80)}`);
    },
  };
}

test("hosted health: not-configured without a database, connected with schema", async () => {
  const off = await runHostedHealth({ config: hostedConfig({}) });
  assert.equal(off.status, 200);
  assert.equal(off.json.database, "not-configured");
  const on = await runHostedHealth({ config: config(), client: fakeDb() });
  assert.equal(on.status, 200);
  assert.equal(on.json.tables, "11/11");
  assert.equal(JSON.stringify(on).includes("postgres://"), false);
});

test("hosted ingest: first delivery queued once, duplicate absorbed", async () => {
  const db = fakeDb();
  const input = { config: config(), client: db,
    headers: signedHeaders(), rawBody: BODY, nowSeconds: NOW };
  const first = await handleHostedIngest(input);
  assert.equal(first.status, 202);
  assert.equal(first.json.duplicate, false);
  assert.ok(first.json.deliveryId);
  const second = await handleHostedIngest(input);
  assert.equal(second.status, 200);
  assert.equal(second.json.duplicate, true);
  assert.equal(second.json.deliveryId, null);
  assert.equal(second.json.eventId, first.json.eventId);
  // The source secret itself is never sent to the database.
  assert.equal(JSON.stringify(db.state.queries).includes(SECRET), false);
});

test("hosted ingest: bad signature and missing config store nothing", async () => {
  const db = fakeDb();
  const bad = await handleHostedIngest({ config: config(), client: db,
    headers: signedHeaders("tampered"), rawBody: BODY, nowSeconds: NOW });
  assert.equal(bad.status, 401);
  assert.equal(db.state.eventRow, null);
  const off = await handleHostedIngest({ config: hostedConfig({}),
    client: null, headers: {}, rawBody: BODY });
  assert.equal(off.status, 503);
});

test("hosted worker tick: auth required, then delivers the queued event", async () => {
  const db = fakeDb();
  await handleHostedIngest({ config: config(), client: db,
    headers: signedHeaders(), rawBody: BODY, nowSeconds: NOW });
  const denied = await runHostedWorkerTick({ config: config(), client: db,
    authorization: "Bearer wrong" });
  assert.equal(denied.status, 401);
  let deliveredBody = null;
  const tick = await runHostedWorkerTick({ config: config(), client: db,
    authorization: "Bearer worker-secret",
    resolve: async () => ["93.184.216.34"],
    fetchImpl: async (url, init) => {
      deliveredBody = new TextDecoder().decode(init.body);
      return new Response("ok", { status: 200 });
    } });
  assert.equal(tick.status, 200);
  assert.equal(tick.json.worked, 1);
  assert.equal(tick.json.outcomes[0].status, "succeeded");
  assert.equal(deliveredBody, BODY);
  assert.equal(db.state.deliveryRow.status, "succeeded");
  assert.equal(db.state.attempts.length, 1);
});

test("worker: in-memory without DATABASE_URL, health endpoint serves", async () => {
  const { createHealthServer, createWorkerStore } =
    await import("../../../apps/worker/src/index.mjs");
  const { kind } = await createWorkerStore("");
  assert.equal(kind, "in-memory");
  const server = createHealthServer(kind);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.worker, "in-memory");
    const missing = await fetch(`http://127.0.0.1:${port}/nope`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});

test("self-test: not configured and preset guard, no secrets returned", async () => {
  const { runHostedSelfTest } = await import("../../../apps/web/api/_hosted.mjs");
  const empty = await runHostedSelfTest({ config: {
    databaseUrl: "", sourceId: "hosted", preset: "standard-webhooks",
    sourceSecret: "", destinationId: "d", destinationUrl: "",
    signingSecret: "", workerSecret: "",
  } });
  assert.equal(empty.status, 503);
  const wrongPreset = await runHostedSelfTest({ config: {
    databaseUrl: "postgres://x", sourceId: "hosted", preset: "stripe",
    sourceSecret: "whsec_ZGVtb19zZWNyZXQ=", destinationId: "d",
    destinationUrl: "https://example.com/hook",
    signingSecret: "s", workerSecret: "w",
  } });
  assert.equal(wrongPreset.status, 501);
  assert.ok(!JSON.stringify(wrongPreset).includes("whsec_"));
});
