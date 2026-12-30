# Proof pack

Local proof for Eventmere v0.1.0 (M0–M5). Nothing here claims production readiness.

## Files (33)

- `.env.example`
- `.github/workflows/ci.yml`
- `.gitignore`
- `CONTRIBUTING.md`
- `LICENSE`
- `README.md`
- `SECURITY.md`
- `apps/web/README.md`
- `apps/web/app/layout.tsx`
- `apps/web/app/page.tsx`
- `apps/web/package.json`
- `apps/worker/README.md`
- `apps/worker/package.json`
- `apps/worker/src/index.mjs`
- `assets/banner.svg`
- `assets/design-mockup.svg`
- `assets/favicon.svg`
- `assets/logo.svg`
- `docs/development.md`
- `docs/proof-pack.md`
- `examples/scenarios/duplicate-completion.yaml`
- `package-lock.json`
- `package.json`
- `packages/core/README.md`
- `packages/core/package.json`
- `packages/core/src/index.d.ts`
- `packages/core/src/index.mjs`
- `packages/core/src/ingest.mjs`
- `packages/core/test/core.test.mjs`
- `packages/core/test/ingest.test.mjs`
- `packages/db/README.md`
- `packages/db/package.json`
- `packages/db/src/index.mjs`

## Tests

`npm test` — 30 passing, 0 failing (Node test runner, no dependencies). M0 core (8):

1. delivery state machine allows the happy path and rejects resurrection
2. delivery outcome follows the published retry policy
3. retry delay backs off with bounded jitter
4. assertions use observed counts only
5. probe markers are validated
6. scenario validation requires version, steps, and valid assertions
7. probe defaults are explicit: poll 500ms, timeout 10s
8. every delivery state transition is explicit (full 7x7 matrix)

## Delivery state transitions

| From | Allowed to |
| --- | --- |
| pending | claimed, disabled_destination |
| claimed | delivering, pending |
| delivering | succeeded, retry_scheduled, dead_lettered, disabled_destination |
| retry_scheduled | claimed, disabled_destination |
| succeeded | (terminal) |
| dead_lettered | (terminal) |
| disabled_destination | (terminal) |

Replay creates a new linked delivery; terminal states never resurrect.
Outcome policy: 2xx succeeded; 408/429/5xx retry_scheduled; 410 disabled_destination; other 4xx dead_lettered.

## Probe defaults (explicit)

- `pollIntervalMs`: 500
- `timeoutMs`: 10000
- Exported as frozen `probeDefaults` from `packages/core`, resolved by `resolveProbeOptions()`, overridable per scenario (`probe:` block, see `examples/scenarios/duplicate-completion.yaml`), validated positive and poll <= timeout.
- Assertions are observed-count only; no exactly-once claim.

## CI action pins (SHA-pinned, verified 2026-12-26)

Verified with `git ls-remote` against each action repository; annotated tags pinned to their peeled commit.

| Action | Pin | Tag |
| --- | --- | --- |
| actions/checkout | `11d5960a326750d5838078e36cf38b85af677262` | v4.4.0 |
| actions/setup-node | `49933ea5288caeca8642d1e84afbd3f7d6820020` | v4.4.0 |
| github/codeql-action/init | `107d1bed955603d0450c957e04541fd3660ec063` | v3.39.7 |
| github/codeql-action/analyze | `107d1bed955603d0450c957e04541fd3660ec063` | v3.39.7 |

No floating refs: `grep -RnE 'uses:.*@(v[0-9]+|main|master|latest)' .github/` returns no matches.

## Attribution and secrets grep proof

- AI-attribution grep (agent/tool names, co-author trailers, generated-by phrasing; case-insensitive, whole tree): **no matches**.
- Secret-pattern grep (common provider key shapes, private-key headers, non-placeholder password/secret assignments): **no matches**. `.env.example` contains placeholders only.

## M1 ingest (22 tests)

`packages/core/src/ingest.mjs` — platform-neutral (WebCrypto), verification
over exact raw bytes, verdicts never contain the secret or expected signature:

1. standard webhooks: valid signature verifies, dedupe absorbs the duplicate
2. stripe and github presets verify and dedupe on their event ids
3. same dedupe key under a different source is a different event
4. tampered body and wrong secret are 401 mismatches, nothing stored
5. verification is over raw bytes: re-serialised JSON does not verify
6. stale and future timestamps are rejected with a plain explanation (300s tolerance, edge inclusive)
7. secret rotation: any matching v1 entry passes
8. missing and malformed headers explain themselves
9. header injection and oversized headers are rejected before verification
10. payload cap: at-cap accepted, over-cap is 413 before signature work (default 256KB)
11. header names are case-insensitive
12. verdicts never leak the secret or expected signature

Aquila M1 proof additions (concurrent / replay / rotation / malformed /
oversize / no-secrets):

13. concurrent duplicates: 25 parallel deliveries store exactly one event
    (one 202, twenty-four 200 duplicates, same event id)
14. concurrent distinct events all insert
15. replay: stale signed event is rejected and stores nothing
16. replay: same id with a different valid body is absorbed, original kept
17. rotation dual-overlap: old and new secrets both verify, retired fails
    (`secret` accepts `[current, previous]` for all three presets)
18. rotation: stripe header with several v1 entries, any match passes
19. malformed matrix: bad timestamps, undecodable signatures, short hex,
    empty secrets
20. malformed payloads: non-JSON stripe body dedupes by content hash,
    empty body verifies
21. oversize: default 256KB cap rejects cap+1 with 413, header at cap is
    not too large
22. no-secrets: no verdict, result or stored event contains any configured
    secret (including the previous/rotation secret)

Store-once contract: atomic `insertOnce`, unique `(source_id, dedupe_key)`.
The in-memory store is proven above; the PostgreSQL store is **not yet
implemented** — `packages/db/src/index.mjs` records the contract it must
honour (`INSERT ... ON CONFLICT (source_id, dedupe_key) DO NOTHING`, then
select the existing row). Duplicates return 200, first delivery 202.


## M2–M5 (12 more tests, 42 total)

- M2 delivery: SSRF matrix (private/loopback/metadata/mapped IPs, DNS
  rebinding, credentials in URL), Retry-After cap, header allowlist,
  worker success/retry/DLQ/410-disable, redirect refusal, lease expiry,
  linked replay + cap + bulk confirmation.
- M3 scenario: shipped YAML parses and passes, all six agent-callback
  scenarios pass in the simulator, runner polls the probe contract
  (also proven end-to-end against `examples/sample-handler.mjs` with
  JUnit XML and exit code 0).
- M5 platform: scoped hashed tokens, session cookie/CSRF, login throttle,
  single-use recovery codes, MCP scope/redaction/simulate, traceparent +
  OTLP payload, queue metrics, OpenAPI + replay auth/idempotency.
- M4 UI: Tide Glass static demo at https://eventmere.vercel.app running
  the shared core (`apps/web/core/`, synced by `scripts/sync-web-core.mjs`).

## v0.2.0 — PostgreSQL adapter + passkey (8 more tests, 50 total)

- Postgres adapter tested against a recording pg-compatible fake:
  atomic `ON CONFLICT` insertOnce + duplicate fallback, `SKIP LOCKED`
  claim with lease expiry and circuit guard, finish/circuit update,
  health check. No live PostgreSQL was available in the build
  environment, so a real-database integration run is still owed before
  production claims; SQL is parameterised throughout.
- Passkey: ES256 options, enrolment challenge/origin/RP checks with
  single-use challenge, wrong-origin rejection, and assertion
  verification against a real WebCrypto ECDSA signature with counter
  clone detection.
- Name gate 2026-12-28 (no spend): npm unclaimed; no NS/A for
  .com/.io/.dev/.app/.co; RDAP blocked (403), trademark inconclusive.
  Availability/clearance not claimed.

## Files (56)

- `.env.example`
- `.github/workflows/ci.yml`
- `.gitignore`
- `CHANGELOG.md`
- `CONTRIBUTING.md`
- `LICENSE`
- `README.md`
- `SECURITY.md`
- `apps/web/README.md`
- `apps/web/app.js`
- `apps/web/app/layout.tsx`
- `apps/web/app/page.tsx`
- `apps/web/core/delivery.mjs`
- `apps/web/core/index.mjs`
- `apps/web/core/ingest.mjs`
- `apps/web/core/platform.mjs`
- `apps/web/core/scenario.mjs`
- `apps/web/favicon.svg`
- `apps/web/index.html`
- `apps/web/logo.svg`
- `apps/web/package.json`
- `apps/web/styles.css`
- `apps/web/vercel.json`
- `apps/worker/README.md`
- `apps/worker/package.json`
- `apps/worker/src/index.mjs`
- `assets/banner.svg`
- `assets/design-mockup.svg`
- `assets/favicon.svg`
- `assets/logo.svg`
- `docker-compose.yml`
- `docs/development.md`
- `docs/proof-pack.md`
- `examples/sample-handler.mjs`
- `examples/scenarios/duplicate-completion.yaml`
- `package-lock.json`
- `package.json`
- `packages/core/README.md`
- `packages/core/package.json`
- `packages/core/src/cli.mjs`
- `packages/core/src/delivery.mjs`
- `packages/core/src/index.d.ts`
- `packages/core/src/index.mjs`
- `packages/core/src/ingest.mjs`
- `packages/core/src/platform.mjs`
- `packages/core/src/scenario.mjs`
- `packages/core/test/core.test.mjs`
- `packages/core/test/delivery.test.mjs`
- `packages/core/test/ingest.test.mjs`
- `packages/core/test/scenario-platform.test.mjs`
- `packages/db/README.md`
- `packages/db/package.json`
- `packages/db/schema.sql`
- `packages/db/src/index.mjs`
- `scripts/sync-web-core.mjs`
- `vercel.json`

## v0.3.0 — Real PostgreSQL CI + hosted sandbox (52 tests + integration)

- CI `integration` job runs a real PostgreSQL 16 service container and
  `npm run test:integration`: schema, concurrent-duplicate dedupe (10 parallel
  copies absorbed, original kept), two concurrent claims taking different
  rows via `SKIP LOCKED`, attempt/DLQ/replay, retention delete. This replaces
  the earlier fake-only caveat for the adapter.
- Hosted sandbox `/api/sandbox` (Vercel function): stateless, sample data,
  no storage, no outbound, user URLs rejected; 2 unit tests prove the pack
  verdicts and unknown-scenario rejection.
- Live page copy corrected to 52/52 and demo-vs-product honesty.

## Unreleased — pack command (59 tests)

- `eventmere pack [--junit out.xml]` / `runPack`: all six scenarios in one
  call, fresh handler per scenario, observed-count verdicts, exit code.
- Failure-path tests: partial failure flips exit code while others run;
  malformed and duplicate-named scenarios fail in place with JUnit detail;
  empty/non-array pack never reports a false green; probe timeout and
  malformed probe payload exit 1 instead of crashing; CLI pack exits 0
  with a 6-test JUnit file and exits 2 on a missing `--junit` value.
