// PostgreSQL store adapter. Dependency-free: inject any pg-compatible
// client/pool exposing query(text, params) -> { rows } (node-postgres Pool
// or Client). All values are bound parameters; no string interpolation of
// user data. Identifiers below are fixed literals only.

const iso = (v) => (v == null ? null : v instanceof Date ? v.getTime() : Date.parse(v) || v);
const bytes = (v) => (v == null ? v : Buffer.isBuffer(v) ? new Uint8Array(v) : v);

export function mapEventRow(row) {
  if (!row) return null;
  return { id: row.id, sourceId: row.source_id, dedupeKey: row.dedupe_key,
    payload: bytes(row.payload), payloadBytes: row.payload_bytes,
    verdict: row.verdict, receivedAt: iso(row.received_at) };
}
export function mapDeliveryRow(row) {
  if (!row) return null;
  return { id: row.id, eventId: row.event_id, destinationId: row.destination_id,
    url: row.url ?? null, payload: bytes(row.payload ?? null), replayOf: row.replay_of,
    status: row.status, attempt: row.attempt, nextAttemptAt: iso(row.next_attempt_at),
    leaseExpiresAt: iso(row.lease_expires_at), lastError: row.last_error,
    createdAt: iso(row.created_at) };
}

export function createPostgresEventStore(client) {
  if (!client?.query) throw new TypeError("a pg-compatible client with query() is required");
  return {
    // Atomic store-once: unique (source_id, dedupe_key) + ON CONFLICT.
    async insertOnce(event) {
      const payload = typeof event.payload === "string" ? Buffer.from(event.payload) : Buffer.from(event.payload);
      const inserted = await client.query(
        `INSERT INTO events (id, source_id, dedupe_key, payload, payload_bytes, verdict)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (source_id, dedupe_key) DO NOTHING RETURNING *`,
        [event.id, event.sourceId, event.dedupeKey, payload, payload.length, JSON.stringify(event.verdict ?? {})]);
      if (inserted.rows[0]) return { inserted: true, event: mapEventRow(inserted.rows[0]) };
      const existing = await client.query(
        `SELECT * FROM events WHERE source_id=$1 AND dedupe_key=$2`, [event.sourceId, event.dedupeKey]);
      return { inserted: false, event: mapEventRow(existing.rows[0]) };
    },
    async get(id) {
      const r = await client.query(`SELECT * FROM events WHERE id=$1`, [id]);
      return mapEventRow(r.rows[0]);
    },
    async list({ limit = 50 } = {}) {
      const r = await client.query(`SELECT * FROM events ORDER BY received_at DESC LIMIT $1`,
        [Math.min(Math.max(1, limit), 50)]);
      return r.rows.map(mapEventRow).reverse();
    },
    // Retention delete actually deletes, in foreign-key order: attempts and
    // deliveries reference events (and deliveries reference themselves via
    // replay_of), so children go first, then the events. One transaction on
    // a dedicated connection when the client is a pool.
    async deleteOlderThan(cutoffIso) {
      const oldDeliveries = `SELECT d.id FROM deliveries d
        JOIN events e ON e.id = d.event_id WHERE e.received_at < $1`;
      const run = async (query) => {
        await query(`UPDATE deliveries SET replay_of = NULL
          WHERE replay_of IN (${oldDeliveries})`, [cutoffIso]);
        await query(`DELETE FROM attempts WHERE delivery_id IN (${oldDeliveries})`, [cutoffIso]);
        await query(`DELETE FROM deliveries
          WHERE event_id IN (SELECT id FROM events WHERE received_at < $1)`, [cutoffIso]);
        const r = await query(`DELETE FROM events WHERE received_at < $1`, [cutoffIso]);
        return r.rowCount ?? 0;
      };
      if (typeof client.connect !== "function") return run(client.query.bind(client));
      const conn = await client.connect();
      try {
        await conn.query("BEGIN");
        const deleted = await run(conn.query.bind(conn));
        await conn.query("COMMIT");
        return deleted;
      } catch (err) {
        await conn.query("ROLLBACK").catch(() => {});
        throw err;
      } finally { conn.release?.(); }
    },
  };
}

export function createPostgresDeliveryStore(client, { leaseSeconds = 30 } = {}) {
  if (!client?.query) throw new TypeError("a pg-compatible client with query() is required");
  const joined = `SELECT d.*, dst.url, e.payload FROM deliveries d
    JOIN destinations dst ON dst.id=d.destination_id JOIN events e ON e.id=d.event_id`;
  return {
    async enqueue({ id, eventId, destinationId, replayOf = null }) {
      const r = await client.query(
        `INSERT INTO deliveries (id,event_id,destination_id,replay_of,status) VALUES ($1,$2,$3,$4,'pending') RETURNING *`,
        [id, eventId, destinationId, replayOf]);
      return mapDeliveryRow(r.rows[0]);
    },
    // Leased claim: SKIP LOCKED so concurrent workers never claim the same row;
    // expired leases return to pending first. Circuit-open destinations skipped.
    async claim() {
      await client.query(`UPDATE deliveries SET status='pending', lease_expires_at=NULL
        WHERE status='claimed' AND lease_expires_at <= now()`);
      const r = await client.query(
        `UPDATE deliveries d SET status='claimed', lease_expires_at=now()+($1 || ' seconds')::interval
         WHERE d.id = (SELECT d2.id FROM deliveries d2
           LEFT JOIN circuit_states c ON c.destination_id=d2.destination_id
           WHERE d2.status IN ('pending','retry_scheduled') AND d2.next_attempt_at <= now()
             AND COALESCE(c.disabled,false)=false AND (c.open_until IS NULL OR c.open_until <= now())
           ORDER BY d2.next_attempt_at FOR UPDATE OF d2 SKIP LOCKED LIMIT 1)
         RETURNING d.*`, [String(leaseSeconds)]);
      if (!r.rows[0]) return null;
      const full = await client.query(`${joined} WHERE d.id=$1`, [r.rows[0].id]);
      return mapDeliveryRow(full.rows[0]);
    },
    async beginDelivering(id) {
      const r = await client.query(
        `UPDATE deliveries SET status='delivering', attempt=attempt+1 WHERE id=$1 AND status='claimed' RETURNING *`, [id]);
      if (!r.rows[0]) throw new Error("delivery is not claimed");
      const full = await client.query(`${joined} WHERE d.id=$1`, [id]);
      return mapDeliveryRow(full.rows[0]);
    },
    async recordAttempt(deliveryId, a) {
      await client.query(`INSERT INTO attempts (delivery_id,attempt,http_status,outcome,error) VALUES ($1,$2,$3,$4,$5)`,
        [deliveryId, a.attempt, a.httpStatus ?? null, a.outcome, a.error ?? null]);
    },
    async finish(id, status, { nextAttemptAt = null, error = null } = {}) {
      const r = await client.query(
        `UPDATE deliveries SET status=$2, lease_expires_at=NULL, last_error=$3,
           next_attempt_at=COALESCE($4, next_attempt_at)
         WHERE id=$1 AND status='delivering' RETURNING *`,
        [id, status, error, nextAttemptAt ? new Date(nextAttemptAt).toISOString() : null]);
      if (!r.rows[0]) throw new Error("delivery is not delivering");
      const d = mapDeliveryRow(r.rows[0]);
      if (status === "succeeded") await client.query(
        `INSERT INTO circuit_states (destination_id,failures,open_until,disabled) VALUES ($1,0,NULL,false)
         ON CONFLICT (destination_id) DO UPDATE SET failures=0, open_until=NULL`, [d.destinationId]);
      if (status === "retry_scheduled" || status === "dead_lettered") await client.query(
        `INSERT INTO circuit_states (destination_id,failures) VALUES ($1,1)
         ON CONFLICT (destination_id) DO UPDATE SET failures=circuit_states.failures+1,
           open_until=CASE WHEN circuit_states.failures+1>=5 THEN now()+interval '60 seconds' ELSE circuit_states.open_until END`,
        [d.destinationId]);
      if (status === "disabled_destination") await client.query(
        `INSERT INTO circuit_states (destination_id,disabled) VALUES ($1,true)
         ON CONFLICT (destination_id) DO UPDATE SET disabled=true`, [d.destinationId]);
      return d;
    },
    async listDlq({ cursor = 0, limit = 50 } = {}) {
      const capped = Math.min(Math.max(1, limit), 50);
      const r = await client.query(`${joined} WHERE d.status='dead_lettered' ORDER BY d.created_at LIMIT $1 OFFSET $2`,
        [capped + 1, cursor]);
      const items = r.rows.slice(0, capped).map(mapDeliveryRow);
      return { items, nextCursor: r.rows.length > capped ? cursor + capped : null };
    },
    async replay(deliveryId, newId, cap = 5) {
      const src = await client.query(`SELECT * FROM deliveries WHERE id=$1 AND status='dead_lettered'`, [deliveryId]);
      if (!src.rows[0]) throw new Error("only dead-lettered deliveries can be replayed");
      const active = await client.query(
        `SELECT count(*)::int AS n FROM deliveries WHERE destination_id=$1
         AND status IN ('pending','claimed','delivering','retry_scheduled')`, [src.rows[0].destination_id]);
      if (active.rows[0].n >= cap) throw new Error("replay cap reached for destination");
      return this.enqueue({ id: newId, eventId: src.rows[0].event_id,
        destinationId: src.rows[0].destination_id, replayOf: deliveryId });
    },
    async reEnableDestination(id) {
      await client.query(`INSERT INTO circuit_states (destination_id,failures,open_until,disabled) VALUES ($1,0,NULL,false)
        ON CONFLICT (destination_id) DO UPDATE SET failures=0, open_until=NULL, disabled=false`, [id]);
    },
  };
}

export async function checkPostgresHealth(client) {
  const r = await client.query(`SELECT 1 AS ok`);
  return r.rows[0]?.ok === 1;
}
