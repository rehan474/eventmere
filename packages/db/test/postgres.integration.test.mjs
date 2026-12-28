// Real PostgreSQL integration test. Runs in CI against a postgres service
// container (DATABASE_URL set); skipped locally without one. This proves the
// adapter against a real database, not a fake: schema, atomic dedupe,
// SKIP LOCKED claim, DLQ/replay and retention.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createPostgresEventStore, createPostgresDeliveryStore, checkPostgresHealth }
  from "../src/postgres.mjs";

const url = process.env.DATABASE_URL;
test("postgres adapter against a real database", { skip: !url && "DATABASE_URL not set" }, async () => {
  const { default: pg } = await import("pg");
  const pool = new pg.Pool({ connectionString: url });
  try {
    assert.equal(await checkPostgresHealth(pool), true);
    const schema = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
    await pool.query(`DROP TABLE IF EXISTS audit_log, passkey_credentials, sessions,
      api_tokens, scenarios, circuit_states, attempts, deliveries, destinations,
      events, sources CASCADE`);
    await pool.query(schema);
    await pool.query(`INSERT INTO sources (id,name,preset,secret_encrypted)
      VALUES ('src_it','integration','standard-webhooks','\\x00')`);
    await pool.query(`INSERT INTO destinations (id,url) VALUES ('dst_it','https://example.com/hook')`);

    const events = createPostgresEventStore(pool);
    const deliveries = createPostgresDeliveryStore(pool);
    const payload = JSON.stringify({ type: "job.completed", id: "evt_it" });
    const first = await events.insertOnce({ id: "evt_it_1", sourceId: "src_it",
      dedupeKey: "job.completed:1", payload, verdict: { ok: true } });
    assert.equal(first.inserted, true);
    // Concurrent duplicates: exactly the first wins, the rest are absorbed.
    const dups = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      events.insertOnce({ id: `evt_it_dup_${i}`, sourceId: "src_it",
        dedupeKey: "job.completed:1", payload, verdict: { ok: true } })));
    assert.equal(dups.filter((d) => d.inserted).length, 0);
    assert.ok(dups.every((d) => d.event.id === "evt_it_1"));
    const stored = await events.get("evt_it_1");
    assert.equal(new TextDecoder().decode(stored.payload), payload);

    await deliveries.enqueue({ id: "dlv_it_1", eventId: "evt_it_1", destinationId: "dst_it" });
    await deliveries.enqueue({ id: "dlv_it_2", eventId: "evt_it_1", destinationId: "dst_it" });
    // Two concurrent claims must take different rows (SKIP LOCKED).
    const [c1, c2] = await Promise.all([deliveries.claim(), deliveries.claim()]);
    assert.ok(c1 && c2 && c1.id !== c2.id, "concurrent claims took different deliveries");
    assert.equal(await deliveries.claim(), null);

    const delivering = await deliveries.beginDelivering(c1.id);
    assert.equal(delivering.attempt, 1);
    await deliveries.recordAttempt(c1.id, { attempt: 1, httpStatus: 400, outcome: "dead_lettered" });
    await deliveries.finish(c1.id, "dead_lettered", { error: "HTTP 400" });
    const dlq = await deliveries.listDlq();
    assert.equal(dlq.items.length, 1);
    assert.equal(dlq.items[0].id, c1.id);
    const replayed = await deliveries.replay(c1.id, "dlv_it_replay");
    assert.equal(replayed.replayOf, c1.id);
    assert.equal(replayed.status, "pending");

    // Retention actually deletes, children first: the old event has
    // deliveries, an attempt and a replay referencing them, so a plain
    // event delete would fail the foreign keys.
    await pool.query(`UPDATE events SET received_at = now() - interval '40 days'`);
    assert.equal(await events.deleteOlderThan(new Date(Date.now() - 30 * 864e5).toISOString()), 1);
    for (const table of ["events", "deliveries", "attempts"]) {
      const left = await pool.query(`SELECT count(*)::int AS n FROM ${table}`);
      assert.equal(left.rows[0].n, 0, `${table} empty after retention`);
    }
    assert.equal(await events.deleteOlderThan(new Date().toISOString()), 0);
  } finally { await pool.end(); }
});
