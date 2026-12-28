# @eventmere/db

PostgreSQL schema (`schema.sql`) and store adapter (`src/postgres.mjs`).

The adapter is dependency-free: inject any pg-compatible client or pool
exposing `query(text, params) -> { rows }` (for example node-postgres,
installed by the deployment, not bundled here):

```js
import { createPostgresEventStore, createPostgresDeliveryStore } from "./src/postgres.mjs";
const events = createPostgresEventStore(pool);
const deliveries = createPostgresDeliveryStore(pool);
```

Guarantees: atomic store-once dedupe (`ON CONFLICT (source_id,
dedupe_key) DO NOTHING`, duplicate returns the existing row), leased
delivery claim (`FOR UPDATE SKIP LOCKED`, expired leases return to
pending, circuit-open destinations are skipped), attempt recording,
circuit-breaker state, DLQ pagination, per-destination replay cap and
retention delete. All values are bound parameters.
