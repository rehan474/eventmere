# @eventmere/db

PostgreSQL and Drizzle package placeholder for M0. Schema work covers sources, events, destinations, deliveries, attempts, scenarios, circuit state, tokens, sessions, and audit records, with dedupe uniqueness on `(source_id, dedupe_key)` and queue indexes on `(status, next_attempt_at)` and `(destination_id, status)`.
