# Changelog

## Unreleased

- Hosted instance wiring (free tier): Vercel functions `/api/health`,
  `/api/ingest` and `/api/worker-tick` backed by PostgreSQL (Supabase).
  Ingest verifies signatures over raw bytes, stores once (duplicates
  absorbed) and queues one delivery; the worker tick runs a bounded,
  authenticated delivery pass over the leased queue with the shared
  SSRF-safe core. Off by default: without `DATABASE_URL` and the
  `EVENTMERE_*` secrets, health reports not-configured and nothing is
  stored. Source secret is never written to the database (hash only).
  65 tests.

- `eventmere pack [--junit out.xml]`: runs all six agent-callback
  scenarios in one command with observed-count verdicts and a CI exit
  code (`runPack` in core). Failure paths are results, not crashes:
  a malformed or duplicate-named scenario fails in place while the
  rest still run, an empty pack never reports a false green, and a
  probe timeout or malformed probe payload exits 1 with JUnit detail.
  59 tests.

## 0.3.0 — Real PostgreSQL CI and hosted sandbox (2026-12-28)

- Real-database integration test (`packages/db/test/postgres.integration.test.mjs`)
  run in CI against a PostgreSQL 16 service container: schema apply, atomic
  dedupe under concurrent duplicates, concurrent `SKIP LOCKED` claims taking
  different rows, DLQ + linked replay, retention delete. `pg` is a pinned
  devDependency for this test only; runtime stays dependency-free.
- Hosted sandbox: stateless Vercel function at `/api/sandbox` runs the
  agent-callback pack through the shared core and returns observed-count
  verdicts. Sample data only, stores nothing, makes no outbound calls and
  rejects user URLs, so it cannot be used as an SSRF relay. It is a demo,
  not the self-hosted product.
- Live copy honesty: demo page now shows 52/52, labels the sandbox and
  in-memory demo clearly, and no longer implies a hosted full product.
- 52 tests + real-database integration, zero runtime dependencies.
- No custom domain bought or configured; Vercel only.

## 0.2.0 — PostgreSQL adapter and passkey enrolment (2026-12-28)

- PostgreSQL store adapter (`packages/db/src/postgres.mjs`): atomic
  store-once dedupe via `ON CONFLICT (source_id, dedupe_key)`, leased
  claim with `FOR UPDATE SKIP LOCKED` + lease expiry + circuit guard,
  attempt recording, circuit-breaker state, DLQ pagination, capped
  replay and retention delete. Dependency-free: inject any
  pg-compatible client (`query(text, params)`).
- Passkey enrolment and assertion (`packages/core/src/passkey.mjs`):
  ES256 credentials, attestation-none enrolment after bootstrap,
  single-use expiring challenges, origin/RP-ID checks, WebCrypto
  ECDSA signature verification and signature-counter clone detection.
  `passkey_credentials` table added to the schema.
- Name gate rechecked 2026-12-28, no spend: npm `eventmere` still
  unclaimed (registry 404); no NS/A records returned for
  eventmere.com/.io/.dev/.app/.co; RDAP lookups were blocked (403)
  and trademark search was inconclusive, so domain availability and
  trademark clearance are NOT claimed — registrar/trademark checks
  remain before any launch claim or purchase.
- 50 tests, zero runtime dependencies.

## 0.1.0 — Delivery, scenarios, Tide Glass UI and platform (2026-12-27)

- M2 delivery engine: SSRF-safe destinations (https-only, private-IP and
  DNS-rebinding checks, no redirects), leased queue with expiry, retries
  with backoff + jitter and capped Retry-After, circuit breaker, DLQ,
  linked replay with per-destination cap and bulk confirmation.
- M3 scenario-as-code: YAML parser, six-scenario agent-callback pack,
  in-browser simulator from the shared core, local/CI runner with probe
  polling, JUnit XML and exit codes, sample handler with probe contract.
- M4 modern Tide Glass UI: static demo on Vercel with simulator, signature
  lab (browser-only secret), callback pack and sample command centre.
- M5 platform: scoped hashed tokens, session cookie + CSRF, login
  throttling, single-use recovery codes, MCP stdio read/simulate tools
  with redaction and rate limits, OpenTelemetry traceparent + OTLP payload,
  queue metrics from real rows, OpenAPI 3.1 spec and API handler with
  replay auth + idempotency.
- PostgreSQL schema with claim contract (`FOR UPDATE SKIP LOCKED`).
- 42 tests, zero runtime dependencies.

## 0.0.0 — Scaffold and M1 ingest (2026-12-26)

- M0 scaffold, core reliability rules, M1 ingest with signature verdicts
  and store-once dedupe (30 tests).
