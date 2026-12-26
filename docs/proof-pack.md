# M0 proof pack

Local proof for the M0 scaffold. Nothing here claims production readiness.

## Files (31)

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
- `packages/core/test/core.test.mjs`
- `packages/db/README.md`
- `packages/db/package.json`
- `packages/db/src/index.mjs`

## Tests

`npm test` — 8 passing, 0 failing (Node test runner, no dependencies):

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
