// M2 delivery engine: SSRF-safe destinations, leased queue, retries, DLQ,
// replay and circuit breaker. Platform-neutral; network and DNS are injected
// so the same code is testable and runnable in the worker.
import { assertTransition, deliveryOutcome, retryDelayMs } from "./index.mjs";

export const deliveryDefaults = Object.freeze({
  maxAttempts: 5,
  timeoutMs: 10_000,
  maxResponseBytes: 64 * 1024,
  maxRetryAfterMs: 15 * 60_000,
  leaseMs: 30_000,
  circuitFailureThreshold: 5,
  circuitCooldownMs: 60_000,
  replayPerDestinationCap: 5,
});

const BLOCKED_HOSTNAMES = new Set(["localhost", "metadata.google.internal", "metadata"]);

export function isPrivateIp(ip) {
  if (typeof ip !== "string") return true;
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if ([a, b, Number(v4[3]), Number(v4[4])].some((n) => n > 255)) return true;
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, "");
  if (lower.includes(":")) {
    if (lower === "::1" || lower === "::") return true;
    if (/^fe[89ab]/.test(lower)) return true; // link-local fe80::/10
    if (/^f[cd]/.test(lower)) return true; // unique-local fc00::/7
    const mapped = lower.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIp(mapped[1]);
    const mappedHex = lower.match(/::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16), lo = parseInt(mappedHex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
    }
    return false;
  }
  return true; // unparseable is not public
}

// Server-side delivery/replay validation. No localhost exception, ever.
// resolve(hostname) -> array of IP strings (injected; worker uses DNS).
export async function validateDestinationUrl(rawUrl, { resolve, allowHttp = false } = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return { ok: false, reason: "invalid_url" }; }
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:"))
    return { ok: false, reason: "https_required" };
  if (url.username || url.password) return { ok: false, reason: "credentials_in_url" };
  const host = url.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host) || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal"))
    return { ok: false, reason: "blocked_hostname" };
  if (/^[\d.]+$/.test(host) || host.includes(":")) {
    return isPrivateIp(host) ? { ok: false, reason: "private_ip" } : { ok: true, url: url.href, ips: [host] };
  }
  if (!resolve) return { ok: false, reason: "dns_resolver_required" };
  let ips;
  try { ips = await resolve(host); } catch { return { ok: false, reason: "dns_failed" }; }
  if (!Array.isArray(ips) || ips.length === 0) return { ok: false, reason: "dns_empty" };
  if (ips.some(isPrivateIp)) return { ok: false, reason: "resolves_to_private_ip" };
  return { ok: true, url: url.href, ips };
}

export function parseRetryAfterMs(value, now = Date.now(), cap = deliveryDefaults.maxRetryAfterMs) {
  if (!value) return null;
  const seconds = Number(value);
  let ms;
  if (Number.isFinite(seconds) && seconds >= 0) ms = seconds * 1000;
  else {
    const date = Date.parse(value);
    if (Number.isNaN(date)) return null;
    ms = date - now;
  }
  return Math.min(cap, Math.max(0, ms));
}

const ALLOWED_HEADERS = new Set(["content-type", "user-agent", "x-eventmere-event", "x-eventmere-delivery", "x-eventmere-timestamp", "x-eventmere-signature", "traceparent"]);
export function filterDeliveryHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase();
    if (!ALLOWED_HEADERS.has(key)) continue;
    if (/[\r\n]/.test(String(v))) throw new Error(`header injection blocked: ${key}`);
    out[key] = String(v);
  }
  return out;
}

export async function signDelivery(secret, timestampSeconds, bodyBytes) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const prefix = enc.encode(`${timestampSeconds}.`);
  const data = new Uint8Array(prefix.length + bodyBytes.length);
  data.set(prefix); data.set(bodyBytes, prefix.length);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, data));
  return "v1=" + [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// In-memory leased queue with the same semantics as the Postgres contract:
// claim is atomic (no await between check and set), leases expire back to
// pending, terminal states never resurrect, replay is a new linked delivery.
export function createMemoryDeliveryStore() {
  const deliveries = new Map();
  const attempts = [];
  const circuits = new Map();
  let seq = 0;
  const circuit = (id) => circuits.get(id) ?? { destinationId: id, failures: 0, openUntil: 0, disabled: false };
  return {
    enqueue({ eventId, destinationId, url, payload, replayOf = null, now = Date.now() }) {
      const d = { id: `dlv_${++seq}`, eventId, destinationId, url, payload, replayOf,
        status: "pending", attempt: 0, nextAttemptAt: now, leaseExpiresAt: null, createdAt: now, lastError: null };
      deliveries.set(d.id, d);
      return { ...d };
    },
    claim(now = Date.now(), leaseMs = deliveryDefaults.leaseMs) {
      for (const d of deliveries.values()) {
        if (d.status === "claimed" && d.leaseExpiresAt <= now) { assertTransition("claimed", "pending"); d.status = "pending"; }
      }
      for (const d of deliveries.values()) {
        if ((d.status === "pending" || d.status === "retry_scheduled") && d.nextAttemptAt <= now) {
          const c = circuit(d.destinationId);
          if (c.disabled) { assertTransition(d.status, "disabled_destination"); d.status = "disabled_destination"; continue; }
          if (c.openUntil > now) continue;
          assertTransition(d.status, "claimed");
          d.status = "claimed"; d.leaseExpiresAt = now + leaseMs;
          return { ...d };
        }
      }
      return null;
    },
    recordAttempt(deliveryId, attempt) { attempts.push({ deliveryId, ...attempt }); },
    finish(deliveryId, status, { now = Date.now(), nextAttemptAt = null, error = null } = {}) {
      const d = deliveries.get(deliveryId);
      if (!d) throw new Error("unknown delivery");
      assertTransition(d.status, status);
      d.status = status; d.leaseExpiresAt = null; d.lastError = error;
      if (nextAttemptAt !== null) d.nextAttemptAt = nextAttemptAt;
      const c = circuit(d.destinationId);
      if (status === "succeeded") { c.failures = 0; c.openUntil = 0; }
      if (status === "retry_scheduled" || status === "dead_lettered") {
        c.failures += 1;
        if (c.failures >= deliveryDefaults.circuitFailureThreshold) c.openUntil = now + deliveryDefaults.circuitCooldownMs;
      }
      if (status === "disabled_destination") c.disabled = true;
      circuits.set(d.destinationId, c);
      return { ...d };
    },
    beginDelivering(deliveryId) {
      const d = deliveries.get(deliveryId);
      assertTransition(d.status, "delivering");
      d.status = "delivering"; d.attempt += 1;
      return { ...d };
    },
    listDlq({ cursor = 0, limit = 50 } = {}) {
      const all = [...deliveries.values()].filter((d) => d.status === "dead_lettered");
      const page = all.slice(cursor, cursor + Math.min(limit, 50));
      return { items: page.map((d) => ({ ...d })), nextCursor: cursor + page.length < all.length ? cursor + page.length : null };
    },
    get(id) { const d = deliveries.get(id); return d ? { ...d } : null; },
    list() { return [...deliveries.values()].map((d) => ({ ...d })); },
    attemptsFor(id) { return attempts.filter((a) => a.deliveryId === id); },
    circuitState(id) { return { ...circuit(id) }; },
    reEnableDestination(id) { const c = circuit(id); c.disabled = false; c.failures = 0; c.openUntil = 0; circuits.set(id, c); return { ...c }; },
    replay(deliveryId, { now = Date.now() } = {}) {
      const d = deliveries.get(deliveryId);
      if (!d) throw new Error("unknown delivery");
      if (d.status !== "dead_lettered") throw new Error("only dead-lettered deliveries can be replayed");
      const active = [...deliveries.values()].filter((x) => x.destinationId === d.destinationId &&
        ["pending", "claimed", "delivering", "retry_scheduled"].includes(x.status)).length;
      if (active >= deliveryDefaults.replayPerDestinationCap) throw new Error("replay cap reached for destination");
      return this.enqueue({ eventId: d.eventId, destinationId: d.destinationId, url: d.url, payload: d.payload, replayOf: d.id, now });
    },
    replayBulk(ids, { confirmed = false, now = Date.now() } = {}) {
      if (!confirmed) throw new Error("bulk replay requires explicit confirmation");
      return ids.map((id) => this.replay(id, { now }));
    },
  };
}

// One delivery attempt. fetchImpl and resolve are injected; redirects are
// never followed, response body is capped, timeout is enforced.
export async function attemptDelivery(delivery, { fetchImpl, resolve, secret, now = Date.now(), random = Math.random, allowHttp = false } = {}) {
  const check = await validateDestinationUrl(delivery.url, { resolve, allowHttp });
  if (!check.ok) return { status: "dead_lettered", error: `ssrf_blocked:${check.reason}`, httpStatus: null };
  const body = typeof delivery.payload === "string" ? new TextEncoder().encode(delivery.payload) : delivery.payload;
  const ts = Math.floor(now / 1000);
  const headers = filterDeliveryHeaders({
    "content-type": "application/json",
    "user-agent": "Eventmere/0.1",
    "x-eventmere-event": delivery.eventId,
    "x-eventmere-delivery": delivery.id,
    "x-eventmere-timestamp": String(ts),
    ...(secret ? { "x-eventmere-signature": await signDelivery(secret, ts, body) } : {}),
  });
  let response;
  try {
    response = await fetchImpl(check.url, { method: "POST", headers, body, redirect: "manual",
      signal: AbortSignal.timeout(deliveryDefaults.timeoutMs) });
  } catch (err) {
    const retryable = delivery.attempt < deliveryDefaults.maxAttempts;
    return { status: retryable ? "retry_scheduled" : "dead_lettered",
      error: `network:${err?.name ?? "error"}`, httpStatus: null,
      nextAttemptAt: retryable ? now + retryDelayMs(delivery.attempt, random) : null };
  }
  if (response.status >= 300 && response.status < 400)
    return { status: "dead_lettered", error: "redirect_not_followed", httpStatus: response.status };
  const text = await response.text().catch(() => "");
  const capped = text.slice(0, deliveryDefaults.maxResponseBytes);
  let status = deliveryOutcome(response.status);
  if (status === "retry_scheduled" && delivery.attempt >= deliveryDefaults.maxAttempts) status = "dead_lettered";
  const retryAfter = parseRetryAfterMs(response.headers?.get?.("retry-after"), now);
  return { status, httpStatus: response.status, responseSnippet: capped.slice(0, 512),
    error: status === "succeeded" ? null : `http_${response.status}`,
    nextAttemptAt: status === "retry_scheduled" ? now + (retryAfter ?? retryDelayMs(delivery.attempt, random)) : null };
}

export async function runWorkerOnce(store, deps = {}) {
  // Store methods may be sync (in-memory) or async (PostgreSQL); await both.
  const claimed = await store.claim(deps.now ?? Date.now());
  if (!claimed) return { worked: false };
  const delivering = await store.beginDelivering(claimed.id);
  const result = await attemptDelivery(delivering, deps);
  await store.recordAttempt(claimed.id, { attempt: delivering.attempt, at: deps.now ?? Date.now(),
    httpStatus: result.httpStatus, outcome: result.status, error: result.error });
  const finished = await store.finish(claimed.id, result.status,
    { now: deps.now ?? Date.now(), nextAttemptAt: result.nextAttemptAt ?? null, error: result.error });
  return { worked: true, delivery: finished, result };
}
