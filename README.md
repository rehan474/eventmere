<p align="center">
  <img src="assets/banner.svg" alt="Eventmere — agent-event reliability studio" width="100%">
</p>

<p align="center">
  <a href="https://github.com/rehan474/eventmere/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/rehan474/eventmere/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Status: early development" src="https://img.shields.io/badge/status-early%20development-BC3F0B">
  <img alt="Node 24+" src="https://img.shields.io/badge/node-%3E%3D24-0F766E">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-native-0C1F1C">
  <a href="LICENSE"><img alt="Licence: MIT" src="https://img.shields.io/badge/licence-MIT-134E4A"></a>
</p>

<h3 align="center">AI jobs finish when they finish.<br>Prove your handler survives the callback — before an agent acts twice.</h3>

<p align="center">
  Self-hosted, TypeScript-native reliability studio for asynchronous agent callbacks.<br>
  Receive · verify · dedupe · deliver · retry · replay · <strong>break it on purpose</strong>
</p>

> [!WARNING]
> **Early development — M1 ingest.** Core reliability rules plus raw-event ingest with signature verdicts and store-once dedupe are in place and tested; the worker and UI are being built milestone by milestone (see [Roadmap](#roadmap)). Not ready for production use yet. Static landing/demo: **https://eventmere.vercel.app** (browser simulator with sample data; the self-hosted product runs web + worker + PostgreSQL).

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
  <img src="assets/logo.svg" alt="Eventmere logo" width="72">
  &nbsp;&nbsp;
  <img src="assets/favicon.svg" alt="Eventmere favicon mark" width="32">
</p>

## Features

| Area | What it does | Status |
| --- | --- | --- |
| Core reliability rules | Delivery state machine, retry policy, observed-count assertions, probe validation | ✅ M0, tested |
| Ingest | Raw event capture, store-once dedupe (concurrent + replay proven), 256KB payload cap | ✅ M1 core, tested |
| Signature verdicts | Standard Webhooks, Stripe-style and GitHub-style presets, dual-secret rotation, plain-language explanations | ✅ M1 core, tested |
| Live stream | Event waterfall with attempt timeline (SSE) | 🚧 M1 |
| Worker delivery | Leased queue (`FOR UPDATE SKIP LOCKED`), backoff + jitter, circuit breaker | 🚧 M2 |
| DLQ + replay | Dead-letter queue, linked replay deliveries, bulk-confirm safeguards | 🚧 M2 |
| Simulator studio | In-browser failure simulation from the shared core, zero outbound calls | 🚧 M3 |
| Scenario runner | Versioned YAML, local/CI runs, JUnit XML, exit codes, GitHub Actions example | 🚧 M3 |
| Signature lab | Browser-only verify/tamper playground; secret never leaves the browser | 🚧 M3 |
| Agent-callback pack | Duplicate completion, out-of-order progress, callback after cancellation, stale replay, thin-payload reconciliation, requires-action idle | 🚧 M3 |
| MCP tools | Local stdio, scoped read/simulate token: `inspect_recent_events`, `explain_signature_failure`, `list_dlq`, `run_sandbox_scenario` | 🚧 M4 |
| Auth | Env-bootstrapped admin, passkeys, scoped API tokens, recovery codes | 🚧 M4 |
| Observability | OpenTelemetry trace propagation + OTLP export, queue metrics from real attempt rows | 🚧 M4 |
| API | Code-first OpenAPI with generated examples | 🚧 M4 |

Status key: ✅ in this repo and tested · 🚧 planned milestone, not yet shipped. Nothing in the 🚧 rows should be read as available today.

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

## Quickstart (M1)

Requirements: Node.js 24+. The core package has no runtime dependencies. PostgreSQL is the only required infrastructure for the planned full stack; the M1 core tests need no database (the PostgreSQL store is not implemented yet).

```bash
git clone https://github.com/rehan474/eventmere.git
cd eventmere
npm test        # core rules + M1 ingest — 30 tests, no dependencies
```

Full-stack quickstart (Docker Compose, clean-clone verified) lands with M5. Until then, `docs/proof-pack.md` records exactly what M0/M1 prove: file list, test names, state transitions, CI pins and grep proof.

## Architecture

Monorepo, PostgreSQL-only infrastructure, platform-neutral core shared by browser, worker and CI:

```text
apps/
  web/        Next.js + TypeScript — command centre, simulator, signature lab
  worker/     Node + TypeScript — leased delivery queue, retries, DLQ
packages/
  core/       Platform-neutral rules: state machine, retry policy, assertions, probe
  db/         PostgreSQL schema (Drizzle), transactional outbox
examples/
  scenarios/  Versioned scenario YAML
assets/       Logo, banner, favicon, design mockup (SVG)
docs/         Development rules, proof pack
```

## Security

Security is a milestone gate, not a polish step. Highlights — full model in [SECURITY.md](SECURITY.md):

- **No public sign-up (M4).** Env-bootstrapped admin, HttpOnly cookies, CSRF protection, login throttling, hashed recovery codes, passkey enrolment after bootstrap.
- **SSRF-safe delivery (M2).** HTTPS-only in production, validated public IPs only, private/loopback/link-local/metadata and IPv4-mapped IPv6 blocked, redirects disabled, timeouts, response caps, header allowlist. No localhost exception for server delivery, ever.
- **Runner trust boundary.** The scenario runner is local/CI only and may target localhost in *your* environment; secrets come from the environment, are never printed, and reports are redacted.
- **Secrets shown once (M4)**, encrypted at rest (AES-256-GCM); core verification already supports dual-overlap rotation (`[current, previous]`).
- **MCP payloads are untrusted (M4)**: truncated, labelled, redacted; scoped tokens, rate limits, contract tests.
- **Supply chain:** SHA-pinned GitHub Actions, CodeQL, Dependabot, pinned dependency versions.

## Honest comparison

Eventmere is not a hosted webhook gateway and does not try to replace one.

| | Eventmere | Hookdeck Outpost | Svix / Convoy |
| --- | --- | --- | --- |
| Focus | Prove *your handler* survives agent callbacks | Self-hosted event delivery platform | Hosted/self-hosted webhook delivery |
| Scenario-as-code vs your endpoint | Core feature (M3) | Not the focus | Not the focus |
| Agent-callback failure pack | Core feature (M3) | — | — |
| Stack | TypeScript + PostgreSQL only | Go + multiple infra options | Varies |
| Status | Early development (M1) | Production | Production |

Existing tools cover parts of this space well. Eventmere's wedge is handler-proof for asynchronous agent callbacks in a small TypeScript/PostgreSQL self-host. No first/only claims — if a comparison here is wrong, open an issue and it will be corrected.

## Roadmap

| Milestone | Scope | Status |
| --- | --- | --- |
| **M0** | Repo, monorepo, core rules, CI, security docs, proof pack | ✅ Scaffold complete |
| **M1** | Ingest, signature verdicts, dedupe | ✅ Core complete; live stream next |
| **M2** | Worker, delivery, DLQ, replay | Planned |
| **M3** | Simulator, scenario runner, signature lab, agent-callback pack | Planned |
| **M4** | MCP, passkeys, tokens, OTel, security hardening | Planned |
| **M5** | Docs, verified demo, Compose quickstart, first release | Planned |

Estimated 16–24 focused build days to v0.1.0. Security gates are not compressible.

**Out of MVP scope:** full SDK, CLI, RBAC/multi-tenancy, alerts, transformations, fan-out, billing, hosted sandbox worker, remote HTTP MCP, MCP write/replay tools.

## Contributing

Small, focused changes with tests — see [CONTRIBUTING.md](CONTRIBUTING.md). Ground rules: never commit secrets or real payloads, keep `packages/core` platform-neutral, and never add exactly-once claims.

```bash
npm test
```

## Licence

[MIT](LICENSE) © Mohammad Rehan
