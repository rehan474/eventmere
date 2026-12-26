# Contributing

Thanks for helping improve Eventmere.

## Ground rules

- Keep changes small and focused.
- Add or update tests for behaviour changes.
- Never commit secrets, tokens, real payloads, or customer data.
- Security-sensitive changes need a clear description of the threat model.
- Delivery is at-least-once. Do not add exactly-once claims.

## Local checks

```bash
npm test
```

The core package must stay platform-neutral: no Node.js filesystem, process, or crypto imports. Browser and worker code share it.
