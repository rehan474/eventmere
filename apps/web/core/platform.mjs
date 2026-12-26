// M5 platform: scoped tokens, sessions/CSRF, login throttling, recovery
// codes, MCP stdio tools, OpenTelemetry propagation, OpenAPI + API handler.
// Dependency-free and platform-neutral (WebCrypto only).

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
export async function sha256Hex(text) { return hex(await crypto.subtle.digest("SHA-256", enc.encode(text))); }

export function randomToken(bytes = 32) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}

// Scoped API/MCP tokens: only the hash is stored; shown once at creation.
export async function createScopedToken({ scopes = ["read"], ttlMs = 90 * 24 * 3600_000, now = Date.now() } = {}) {
  const token = `em_${randomToken(24)}`;
  return { token, record: { hash: await sha256Hex(token), scopes, createdAt: now, expiresAt: now + ttlMs, revokedAt: null } };
}
export async function verifyScopedToken(token, record, requiredScope, now = Date.now()) {
  if (!token || !record || record.revokedAt || record.expiresAt <= now) return false;
  if (requiredScope && !record.scopes.includes(requiredScope)) return false;
  const hash = await sha256Hex(token);
  if (hash.length !== record.hash.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) diff |= hash.charCodeAt(i) ^ record.hash.charCodeAt(i);
  return diff === 0;
}

export function sessionCookie(sessionId, { secure = true } = {}) {
  return `eventmere_session=${sessionId}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400${secure ? "; Secure" : ""}`;
}
export function csrfToken(sessionId, secret) { return sha256Hex(`${sessionId}.${secret}`); }
export async function verifyCsrf(sessionId, secret, presented) {
  return Boolean(presented) && (await csrfToken(sessionId, secret)) === presented;
}

export function createLoginThrottle({ maxFailures = 5, windowMs = 15 * 60_000 } = {}) {
  const failures = new Map();
  return {
    allowed(key, now = Date.now()) {
      const list = (failures.get(key) ?? []).filter((t) => now - t < windowMs);
      failures.set(key, list);
      return list.length < maxFailures;
    },
    recordFailure(key, now = Date.now()) { failures.set(key, [...(failures.get(key) ?? []), now]); },
    recordSuccess(key) { failures.delete(key); },
  };
}

export async function createRecoveryCodes(count = 8) {
  const codes = Array.from({ length: count }, () => randomToken(5).match(/.{4}/g).join("-"));
  return { codes, hashes: await Promise.all(codes.map(sha256Hex)) }; // shown once, hashes stored
}
export async function consumeRecoveryCode(code, hashes) {
  const hash = await sha256Hex(code);
  const idx = hashes.indexOf(hash);
  if (idx === -1) return { ok: false, hashes };
  return { ok: true, hashes: hashes.filter((_, i) => i !== idx) }; // single use
}

// --- MCP (local stdio, JSON-RPC). Read/simulate only; no write tools. ---
export const mcpTools = Object.freeze([
  { name: "inspect_recent_events", scope: "read", description: "List recent events (payloads truncated, labelled untrusted)" },
  { name: "explain_signature_failure", scope: "read", description: "Explain a signature verdict in plain language" },
  { name: "list_dlq", scope: "read", description: "List dead-lettered deliveries" },
  { name: "run_sandbox_scenario", scope: "simulate", description: "Run an agent-callback scenario in the sandbox simulator" },
]);

export function redactPayload(payload, maxBytes = 2048) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload ?? "");
  const redacted = text.replace(/(secret|token|password|authorization)["']?\s*[:=]\s*["'][^"']*["']/gi, "$1:\"[redacted]\"");
  return { untrusted: true, truncated: redacted.length > maxBytes, text: redacted.slice(0, maxBytes) };
}

export function createMcpHandler({ eventStore, deliveryStore, runSimulation, pack, tokenRecord, rateLimitPerMinute = 60 }) {
  const calls = [];
  return async function handleMcp(message, { token, now = Date.now() } = {}) {
    const reply = (result) => ({ jsonrpc: "2.0", id: message.id ?? null, result });
    const error = (code, msg) => ({ jsonrpc: "2.0", id: message.id ?? null, error: { code, message: msg } });
    if (message.method === "tools/list") return reply({ tools: mcpTools });
    if (message.method !== "tools/call") return error(-32601, "method not found");
    const tool = mcpTools.find((t) => t.name === message.params?.name);
    if (!tool) return error(-32602, "unknown tool");
    if (!(await verifyScopedToken(token, tokenRecord, tool.scope, now))) return error(-32001, "unauthorized or missing scope");
    const recent = calls.filter((t) => now - t < 60_000);
    if (recent.length >= rateLimitPerMinute) return error(-32002, "rate limited");
    calls.push(now);
    const args = message.params?.arguments ?? {};
    const limit = Math.min(Math.max(1, args.limit ?? 20), 50);
    if (tool.name === "inspect_recent_events") {
      const events = (await eventStore?.list?.() ?? []).slice(-limit)
        .map((e) => ({ id: e.id, sourceId: e.sourceId, dedupeKey: e.dedupeKey, payload: redactPayload(e.payload) }));
      return reply({ events, nextCursor: null });
    }
    if (tool.name === "list_dlq") return reply(deliveryStore.listDlq({ cursor: args.cursor ?? 0, limit }));
    if (tool.name === "explain_signature_failure")
      return reply({ explanation: args.verdict?.explanation ?? "No verdict supplied; run ingest verification first." });
    if (tool.name === "run_sandbox_scenario") {
      const scenario = pack.find((s) => s.name === args.name) ?? pack[0];
      return reply(runSimulation(scenario));
    }
    return error(-32602, "unknown tool");
  };
}

// --- OpenTelemetry lite: traceparent propagation + OTLP payload ---
export function parseTraceparent(value) {
  const m = String(value ?? "").match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/);
  return m ? { traceId: m[1], spanId: m[2], flags: m[3] } : null;
}
export function newTraceparent(parent) {
  const traceId = parent?.traceId ?? randomToken(16);
  return `00-${traceId}-${randomToken(8)}-01`;
}
export function toOtlpPayload(spans, serviceName = "eventmere") {
  return { resourceSpans: [{ resource: { attributes: [{ key: "service.name", value: { stringValue: serviceName } }] },
    scopeSpans: [{ scope: { name: "eventmere" }, spans: spans.map((s) => ({
      traceId: s.traceId, spanId: s.spanId, name: s.name,
      startTimeUnixNano: String(s.startMs * 1e6), endTimeUnixNano: String(s.endMs * 1e6),
      attributes: Object.entries(s.attributes ?? {}).map(([key, v]) => ({ key, value: { stringValue: String(v) } })),
    })) }] }] };
}
export function queueMetrics(deliveries) {
  const byStatus = {};
  for (const d of deliveries) byStatus[d.status] = (byStatus[d.status] ?? 0) + 1;
  return { total: deliveries.length, byStatus }; // from real delivery rows only
}

// --- OpenAPI + pure API handler ---
export const openApiSpec = Object.freeze({
  openapi: "3.1.0",
  info: { title: "Eventmere API", version: "0.1.0", description: "Agent-event reliability studio" },
  paths: {
    "/healthz": { get: { summary: "Liveness", responses: { 200: { description: "OK" } } } },
    "/readyz": { get: { summary: "Readiness", responses: { 200: { description: "OK" } } } },
    "/api/events": { get: { summary: "List events", responses: { 200: { description: "Events" } } } },
    "/api/dlq": { get: { summary: "List dead-letter queue", responses: { 200: { description: "DLQ page" } } } },
    "/api/deliveries/{id}/replay": { post: { summary: "Replay a dead-lettered delivery (auth + Idempotency-Key)",
      responses: { 202: { description: "Replay queued" }, 401: { description: "Unauthorized" } } } },
    "/api/openapi.json": { get: { summary: "This spec", responses: { 200: { description: "OpenAPI" } } } },
  },
});

export function createApiHandler({ eventStore, deliveryStore, tokenRecord }) {
  const idempotency = new Map();
  return async function handleApi({ method, path, headers = {}, now = Date.now() }) {
    const json = (status, body) => ({ status, headers: { "content-type": "application/json" }, body });
    if (path === "/healthz" || path === "/readyz") return json(200, { ok: true });
    if (path === "/api/openapi.json") return json(200, openApiSpec);
    if (path === "/api/events" && method === "GET")
      return json(200, { events: (await eventStore?.list?.() ?? []).map((e) => ({ id: e.id, sourceId: e.sourceId, dedupeKey: e.dedupeKey })) });
    if (path === "/api/dlq" && method === "GET") return json(200, deliveryStore.listDlq({}));
    const replay = path.match(/^\/api\/deliveries\/([\w-]+)\/replay$/);
    if (replay && method === "POST") {
      const token = (headers.authorization ?? "").replace(/^Bearer /, "");
      if (!(await verifyScopedToken(token, tokenRecord, "write", now))) return json(401, { error: "unauthorized" });
      const key = headers["idempotency-key"];
      if (!key) return json(400, { error: "Idempotency-Key header required" });
      if (idempotency.has(key)) return json(202, idempotency.get(key));
      try {
        const created = deliveryStore.replay(replay[1], { now });
        const body = { replayDeliveryId: created.id, replayOf: created.replayOf };
        idempotency.set(key, body);
        return json(202, body);
      } catch (err) { return json(409, { error: err.message }); }
    }
    return json(404, { error: "not found" });
  };
}
