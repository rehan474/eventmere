# @eventmere/worker

Leased delivery worker: claims deliveries from PostgreSQL when
`DATABASE_URL` is set (Supabase in the hosted free tier), otherwise runs
the in-memory store for local/demo runs. Delivers with the published
retry policy, SSRF-safe DNS checks, circuit breaker and DLQ.

Free hosting: `render.yaml` at the repo root defines a free Render web
service running this worker with a `/healthz` endpoint on `$PORT`.
Free services spin down when idle; delivery resumes on wake, and the
Vercel `/api/worker-tick` endpoint can run a bounded pass meanwhile.

```bash
DATABASE_URL=postgres://... EVENTMERE_SIGNING_SECRET=... npm start
```
