# @eventmere/web

Static Tide Glass landing/demo for Vercel (`eventmere.vercel.app`): `index.html`, `styles.css`, `app.js` — interactive simulator, agent-callback pack and signature lab running the shared core (`core/`, synced by `scripts/sync-web-core.mjs`), zero outbound calls.

`app/` holds an early Next.js placeholder; the shipped v0.1.0 UI is this static Tide Glass demo.

Deploy: Vercel project `eventmere`, root directory `apps/web`, framework preset Other (see `vercel.json`). No environment variables, no build dependencies.
