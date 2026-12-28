# Security

## Reporting

Please report suspected vulnerabilities privately to the repository owner instead of opening a public issue with exploit details.

## Security model

- No public sign-up. The first admin is bootstrapped from environment configuration. Passkey enrolment happens after bootstrap: ES256, single-use expiring challenges, origin and RP-ID checks, signature-counter clone detection.
- Secrets are shown once and stored encrypted at rest.
- Server-side delivery and replay must block private, loopback, link-local, metadata, and IPv4-mapped IPv6 destinations. There is no localhost exception for server delivery.
- The local scenario runner is different: it runs in the user's own environment and may target localhost there. Targets are the user's responsibility, secrets come from the environment, and reports must redact them.
- Payloads shown through MCP tools are untrusted data: truncated, labelled, and redacted.
- Eventmere provides at-least-once delivery. Ordering is not guaranteed.

## Residual risk

DNS rebinding and redirect handling need defence in depth. Delivery uses HTTPS in production, validated public addresses, TLS checks against the original hostname, disabled redirects, timeouts, response caps, and a header allowlist. Any residual risk found during hardening will be documented here before release.
