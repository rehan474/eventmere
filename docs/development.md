# Development notes

## Dependency approach

Pin exact versions when each dependency is first installed, commit the lockfile, and update through reviewed pull requests. Do not use floating `latest` ranges in package manifests. This M0 scaffold intentionally installs nothing yet, so the core tests run with Node alone.

## Design direction

Eventmere uses the v5 Tide Glass direction: supportive colour roles rather than one dark-blue treatment, one button treatment, one loader, one input style, modern hover with tap, active, focus-visible and scroll equivalents, and a compact mobile hero. Mobile is checked separately from desktop because it has no hover.

## High-tech standard (M1+)

Everything high tech, nothing dated: current stable stack only (Next.js/React, TypeScript strict, Node LTS, PostgreSQL, Drizzle), pinned exact versions, secure MCP tooling, OpenTelemetry, passkeys, strict CSP, SSRF-safe delivery, WCAG 2.2 AA + axe CI, Playwright/Vitest, SHA-pinned Actions, CodeQL/Dependabot/OpenSSF, modern Tide Glass design/motion with reduced-motion and mobile tap/focus equivalents. Verify versions against primary docs at install time; no hype/beta in production paths without a measured proof.
