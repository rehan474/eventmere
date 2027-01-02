<p align="center">
  <img src="assets/banner.svg" alt="Eventmere — agent-event reliability studio" width="100%">
</p>

<p align="center">
  <a href="https://github.com/rehan474/eventmere/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/rehan474/eventmere/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Status: v0.3.0" src="https://img.shields.io/badge/status-v0.3.0-0F766E">
  <img alt="Node 24+" src="https://img.shields.io/badge/node-%3E%3D24-0F766E">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-native-0C1F1C">
  <a href="LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-134E4A"></a>
</p>

<h3 align="center">AI jobs finish when they finish.<br>Prove your handler survives the callback — before an agent acts twice.</h3>

<p align="center">
  Self-hosted, TypeScript-native reliability studio for asynchronous agent callbacks.<br>
  Receive · verify · dedupe · deliver · retry · replay · <strong>break it on purpose</strong>
</p>

> **v0.3.0 — M0–M5, production stores, hosted sandbox and a live hosted instance.** Ingest, delivery worker, simulator, scenario runner, signature lab, MCP tools, OpenAPI, Tide Glass UI, a PostgreSQL store adapter (atomic dedupe, `SKIP LOCKED` leased claim, circuit state — proven against a **real PostgreSQL service in CI**, not only a fake) and passkey enrolment/assertion verification are implemented with **65 tests + real-database integration; core has zero runtime dependencies** — inject any pg-compatible client (the hosted functions use `pg`). Live: [eventmere.vercel.app](https://eventmere.vercel.app) — stateless hosted sandbox at `/api/sandbox` (sample data, stores nothing) plus a hosted instance (`/api/health`, `/api/ingest`, `/api/worker-tick`) backed by Supabase PostgreSQL with a Render delivery worker, all on free tiers. Hosted limits, honestly: one env-configured source/destination, free-tier spin-down/pausing, no multi-tenancy or billing yet; the self-hosted product runs web + worker + PostgreSQL. No custom domain; Vercel only.

---

## Why Eventmere?

Modern AI work is asynchronous: a job completes minutes or hours later and calls your system back. That callback can arrive **twice**, **out of order**, **after cancellation**, or as a **thin ID-only payload** that must be reconciled against authoritative state. If your handler is not ready, an agent can act twice — charge twice, send twice, deploy twice.

Eventmere is built to prove handler behaviour before that happens:

- **Scenario-as-code** runs failure cases against *your own* handler, locally and in CI.
- **Observed-count assertions** check what your handler actually did — never an exactly-once claim.
- **A probe contract** lets a scenario poll your handler's markers (`500ms` interval, `10s` timeout by default, explicit and overridable).
- **Signature lab** explains *why* verification failed, in the browser, without your secret leaving it.
- **Delivery engine** with retries, backoff with jitter, dead-letter queue and safe replay.
- **Local MCP tools** so an agent can inspect events and run sandbox scenarios with scoped, read/simulate-only access.

## Design direction

<p align="center">
  <img src="assets/design-mockup.svg" alt="Eventmere command centre design mockup with sample data" width="92%">
</p>

<p align="center"><em>Design mockup with sample data — not a product screenshot. Tide Glass: aqua-tinted glass surfaces, ink text, teal confirms, tangerine acts, rose stops. WCAG 2.2 AA contrast, mobile tap/focus/scroll equivalents for every hover effect.</em></p>

<p align="center">
  <img src="assets/logo-dark.svg" alt="Eventmere logo" width="260">
  &nbsp;&nbsp;
  <img src="assets/favicon.svg" alt="Eventmere favicon mark" width="32">
</p>

## Features

| Area | What it does | Status |
| --- | --- | --- |
| Core reliability rules | Delivery state machine, retry policy, observed-count assertions, probe validation | ✅ M0, tested |
| Ingest | Raw event capture, store-once dedupe (concurrent + replay proven), 256KB payload cap | ✅ M1 core, tested |
| Signature verdicts | Standard Webhooks, Stripe-style and GitHub-style presets, dual-secret rotation, plain-language explanations | ✅ M1 core, tested |
| Live stream | Event waterfall with attempt timeline (sample data in demo) | ✅ M4 UI |
| Worker delivery | Leased queue, backoff + jitter, circuit breaker, SSRF-safe DNS checks | ✅ M2, tested |
| DLQ + replay | Dead-letter queue, linked replay deliveries, bulk-confirm safeguards | ✅ M2, tested |
| Simulator studio | In-browser failure simulation from the shared core, zero outbound calls | ✅ M3, live |
| Scenario runner | Versioned YAML, local/CI runs, JUnit XML, exit codes, sample handler | ✅ M3, tested |
| Signature lab | Browser-only verify/tamper playground; secret never leaves the browser | ✅ M3, live |
| Agent-callback pack | Duplicate completion, out-of-order progress, callback after cancellation, stale replay, thin-payload reconciliation, requires-action idle | ✅ M3, tested |
| MCP tools | Local stdio, scoped read/simulate token: `inspect_recent_events`, `explain_signature_failure`, `list_dlq`, `run_sandbox_scenario` | ✅ M5, tested |
| Auth | Scoped hashed tokens, session cookie + CSRF, login throttling, single-use recovery codes, passkey enrolment + assertion (ES256, single-use challenge, counter clone check) | ✅ tested |
| PostgreSQL adapter | Atomic `ON CONFLICT` dedupe, `FOR UPDATE SKIP LOCKED` leased claim with expiry, circuit breaker state, DLQ/replay, retention delete | ✅ tested against real PostgreSQL in CI |
| Hosted sandbox | Stateless `/api/sandbox` on Vercel runs the callback pack, sample data, no storage/outbound | ✅ live |
| Hosted instance | `/api/ingest` + `/api/worker-tick` on Vercel, Supabase PostgreSQL, Render worker; env-configured single source/destination, free tiers | ✅ live, health 11/11 |
| Observability | OpenTelemetry traceparent + OTLP payload, queue metrics from real delivery rows | ✅ M5, tested |
| API | OpenAPI 3.1 spec + handler, replay auth and idempotency | ✅ M5, tested |

Status key: ✅ in this repo and tested.

## How it works

```mermaid
flowchart LR
    P[AI provider / agent] -->|callback| I[Ingest<br/>raw + verify + dedupe]
    I --> DB[(PostgreSQL<br/>events · deliveries · outbox)]
    DB --> W[Worker<br/>leased queue]
    W -->|deliver · retry · DLQ| H[Your handler]
    H -->|probe markers| S[Scenario runner<br/>local / CI]
    S -->|observed-count assertions| V{Verdict}
    UI[Command centre<br/>waterfall · simulator · signature lab] --> DB
    MCP[MCP tools<br/>local stdio, scoped] --> DB
```

Delivery state machine — terminal states never resurrect; replay creates a new linked delivery:

```mermaid
stateDiagram-v2
    pending --> claimed
    claimed --> delivering
    claimed --> pending: lease expired
    delivering --> succeeded: 2xx
    delivering --> retry_scheduled: 408 / 429 / 5xx
    delivering --> dead_lettered: other 4xx
    delivering --> disabled_destination: 410
    retry_scheduled --> claimed
    pending --> disabled_destination
    retry_scheduled --> disabled_destination
```

## Scenario example

Break your handler on purpose, then assert what it actually did:

```yaml
version: 1
name: duplicate completion is absorbed
steps:
  - type: deliver
    event: job.completed
  - type: duplicate
    event: job.completed
probe:
  pollIntervalMs: 500
  timeoutMs: 10000
assertions:
  - marker: job-completed
    expected: 1
```

The runner polls your probe endpoint — `GET` returning `{"markers":{"job-completed":1}}` — every `500ms` up to `10s` by default, so eventual consistency is handled honestly. Assertions are **observed counts only**: Eventmere provides at-least-once delivery, ordering is not guaranteed, and exactly-once is never claimed.

## Quickstart (v0.3.0)

Requirements: Node.js 24+. The core package has no runtime dependencies. PostgreSQL is the only required infrastructure for the full stack (`docker-compose.yml` + `packages/db/schema.sql`); tests and the simulator need no database.

```bash
git clone https://github.com/rehan474/eventmere.git
cd eventmere
npm test        # 65 tests
npm run test:integration  # real PostgreSQL (needs DATABASE_URL; runs in CI)
npm run simulate  # run the duplicate-completion scenario in the simulator
node packages/core/src/cli.mjs pack --junit pack.xml  # all six callback scenarios, CI exit code
node examples/sample-handler.mjs &  # sample handler + probe on :8787
node packages/core/src/cli.mjs scenario examples/scenarios/duplicate-completion.yaml --target http://localhost:8787/hook --probe http://localhost:8787/probe --junit junit.xml
```

`docs/proof-pack.md` records exactly what is proven: file list, test names, state transitions, CI pins and grep proof. See [CHANGELOG.md](CHANGELOG.md) for the release notes.

## Architecture

Monorepo, PostgreSQL-only infrastructure, platform-neutral core shared by browser, worker and CI:

```text
apps/
  web/        Tide Glass UI — simulator, signature lab, callback pack (static, Vercel)
  worker/     Node — leased delivery queue, retries, DLQ, SSRF-safe DNS
packages/
  core/       Platform-neutral rules: state machine, retry policy, assertions, probe
  db/         PostgreSQL schema + claim contract (FOR UPDATE SKIP LOCKED)
examples/
  scenarios/  Versioned scenario YAML
assets/       Logo, banner, favicon, design mockup (SVG)
docs/         Development rules, proof pack
```

## Security

Security is a milestone gate, not a polish step. Highlights — full model in [SECURITY.md](SECURITY.md):

- **No public sign-up.** HttpOnly session cookies, CSRF protection, login throttling, hashed single-use recovery codes.
- **SSRF-safe delivery.** HTTPS-only in production, validated public IPs only, private/loopback/link-local/metadata and IPv4-mapped IPv6 blocked, redirects disabled, timeouts, response caps, header allowlist. No localhost exception for server delivery, ever.
- **Runner trust boundary.** The scenario runner is local/CI only and may target localhost in *your* environment; secrets come from the environment, are never printed, and reports are redacted.
- **Secrets shown once**; tokens are stored hashed, and verification supports dual-overlap rotation (`[current, previous]`).
- **MCP payloads are untrusted**: truncated, labelled, redacted; scoped tokens and rate limits.
- **Supply chain:** SHA-pinned GitHub Actions, CodeQL, Dependabot, pinned dependency versions.

## Honest comparison

Eventmere is not a hosted webhook gateway and does not try to replace one.

| | Eventmere | Hookdeck Outpost | Svix / Convoy |
| --- | --- | --- | --- |
| Focus | Prove *your handler* survives agent callbacks | Self-hosted event delivery platform | Hosted/self-hosted webhook delivery |
| Scenario-as-code vs your endpoint | Core feature | Not the focus | Not the focus |
| Agent-callback failure pack | Core feature | — | — |
| Stack | TypeScript + PostgreSQL only | Go + multiple infra options | Varies |
| Status | v0.3.0, Postgres adapter (real-DB CI) + passkey + stateless hosted sandbox; in-memory for demo | Production | Production |

Existing tools cover parts of this space well. Eventmere's wedge is handler-proof for asynchronous agent callbacks in a small TypeScript/PostgreSQL self-host. No first/only claims — if a comparison here is wrong, open an issue and it will be corrected.

## Roadmap

| Milestone | Scope | Status |
| --- | --- | --- |
| **M0** | Repo, monorepo, core rules, CI, security docs, proof pack | ✅ Scaffold complete |
| **M1** | Ingest, signature verdicts, dedupe | ✅ Complete |
| **M2** | Worker, delivery, DLQ, replay, SSRF | ✅ Complete |
| **M3** | Simulator, scenario runner, signature lab, agent-callback pack | ✅ Complete |
| **M4** | Modern Tide Glass UI, command centre | ✅ Complete |
| **M5** | MCP, auth core, OTel, OpenAPI, v0.1.0 release | ✅ Complete |

Done since v0.1.0: PostgreSQL store adapter (real-database CI), passkey enrolment, stateless hosted sandbox. Hosted instance is live (Vercel functions + Supabase PostgreSQL + Render worker, free tiers, env-configured single source/destination); a keep-alive schedule pings health endpoints within free allowances. No custom domain. Security gates are not compressible.

**Out of scope for now:** full SDK, RBAC/multi-tenancy, alerts, transformations, fan-out, billing, hosted sandbox worker that calls user URLs, remote HTTP MCP, MCP write/replay tools.

## Contributing

Small, focused changes with tests — see [CONTRIBUTING.md](CONTRIBUTING.md). Ground rules: never commit secrets or real payloads, keep `packages/core` platform-neutral, and never add exactly-once claims.

```bash
npm test
```

## Licence

[MIT](LICENSE) © Mohammad Rehan
