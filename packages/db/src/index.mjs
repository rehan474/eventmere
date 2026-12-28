export const schemaTables = [
  "sources",
  "events",
  "destinations",
  "deliveries",
  "attempts",
  "scenarios",
  "circuit_states",
  "api_tokens",
  "sessions",
  "audit_log",
  "passkey_credentials",
];

// M1 store contract (see packages/core ingestEvent): the PostgreSQL
// implementation must make insertOnce atomic with a unique
// (source_id, dedupe_key) constraint, e.g.
//   INSERT INTO events (...) VALUES (...)
//   ON CONFLICT (source_id, dedupe_key) DO NOTHING RETURNING *
// and fall back to SELECT of the existing row when nothing was inserted.
// Payload is stored as bytea (exact raw bytes), capped at 256KB by ingest.
export const eventStoreContract = Object.freeze({
  uniqueConstraint: ["source_id", "dedupe_key"],
  payloadColumnType: "bytea",
  insertOnceAtomic: true,
});

export { createPostgresEventStore, createPostgresDeliveryStore, checkPostgresHealth, mapEventRow, mapDeliveryRow } from "./postgres.mjs";
