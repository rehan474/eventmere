# Changelog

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
