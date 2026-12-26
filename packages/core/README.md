# @eventmere/core

Platform-neutral logic shared by the web app, worker, browser simulator, scenario runner, and MCP tools. No Node.js filesystem, process, or crypto imports — WebCrypto only.

- Delivery state machine, retry policy, observed-count assertions, probe validation (M0)
- Ingest (M1): raw-event capture, Standard Webhooks / Stripe-style / GitHub-style signature verification with plain-language verdicts, 256KB payload cap, store-once dedupe via an atomic `insertOnce` store interface, in-memory store for tests and the simulator
