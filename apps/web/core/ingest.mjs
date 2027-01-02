// M1 ingest: raw-event capture, signature verdicts, store-once dedupe.
// Platform-neutral: WebCrypto only, no Node imports. Verification always
// runs over the exact raw bytes received — never re-serialised JSON.

export const ingestDefaults = Object.freeze({
  maxPayloadBytes: 256 * 1024,
  timestampToleranceSeconds: 300,
  maxHeaderBytes: 8 * 1024,
});

export const signaturePresets = Object.freeze([
  "standard-webhooks",
  "stripe",
  "github",
]);

const encoder = new TextEncoder();

function toBytes(rawBody) {
  if (rawBody instanceof Uint8Array) return rawBody;
  if (typeof rawBody === "string") return encoder.encode(rawBody);
  if (rawBody instanceof ArrayBuffer) return new Uint8Array(rawBody);
  throw new TypeError("rawBody must be a string, Uint8Array, or ArrayBuffer");
}

function concatBytes(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function base64ToBytes(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(value) {
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(value)) return null;
  const bytes = new Uint8Array(value.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(value.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

// Length is not secret for fixed-size HMACs; compare every byte regardless.
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hmacSha256(keyBytes, messageBytes) {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, messageBytes));
}

async function sha256Hex(bytes) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

// Normalise headers to a lowercase map. Rejects CRLF (header injection)
// and oversized values before any signature work happens.
export function normalizeHeaders(headers = {}) {
  const entries =
    headers instanceof Map ? [...headers.entries()] : Object.entries(headers);
  const normalized = {};
  for (const [name, value] of entries) {
    if (typeof value !== "string") continue;
    if (/[\r\n]/.test(value)) {
      return { ok: false, code: "header_injection", header: String(name).toLowerCase() };
    }
    if (encoder.encode(value).length > ingestDefaults.maxHeaderBytes) {
      return { ok: false, code: "header_too_large", header: String(name).toLowerCase() };
    }
    normalized[String(name).toLowerCase()] = value.trim();
  }
  return { ok: true, headers: normalized };
}

function verdict(preset, ok, code, explanation, extra = {}) {
  return { preset, ok, code, explanation, ...extra };
}

function checkTimestamp(preset, timestampSeconds, nowSeconds, toleranceSeconds) {
  if (!Number.isFinite(timestampSeconds)) {
    return verdict(preset, false, "malformed_timestamp",
      "The signature timestamp is not a number, so freshness cannot be checked.");
  }
  const skew = Math.abs(nowSeconds - timestampSeconds);
  if (skew > toleranceSeconds) {
    return verdict(preset, false, "timestamp_out_of_tolerance",
      `The signature timestamp is ${Math.round(skew)}s from server time, outside the ${toleranceSeconds}s tolerance. This usually means a replayed event or a clock problem.`,
      { timestampSeconds, skewSeconds: Math.round(skew) });
  }
  return null;
}

async function verifyStandardWebhooks({ headers, rawBytes, secret, nowSeconds, toleranceSeconds }) {
  const id = headers["webhook-id"];
  const timestamp = headers["webhook-timestamp"];
  const signature = headers["webhook-signature"];
  if (!id || !timestamp || !signature) {
    return verdict("standard-webhooks", false, "missing_headers",
      "Standard Webhooks needs webhook-id, webhook-timestamp and webhook-signature headers; at least one is missing.");
  }
  const stale = checkTimestamp("standard-webhooks", Number(timestamp), nowSeconds, toleranceSeconds);
  if (stale) return stale;

  let keyBytes;
  try {
    keyBytes = base64ToBytes(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  } catch {
    return verdict("standard-webhooks", false, "malformed_secret",
      "The configured secret is not valid base64 (expected a whsec_ secret).");
  }
  const signed = concatBytes(encoder.encode(`${id}.${timestamp}.`), rawBytes);
  const expected = await hmacSha256(keyBytes, signed);

  // Header carries space-separated "v1,<base64>" entries; any match passes
  // so secret rotation with overlapping signatures keeps working.
  let sawV1 = false;
  let sawDecodableV1 = false;
  for (const entry of signature.split(" ")) {
    const [version, value] = entry.split(",", 2);
    if (version !== "v1" || !value) continue;
    sawV1 = true;
    let candidate;
    try {
      candidate = base64ToBytes(value);
    } catch {
      continue;
    }
    if (candidate.length !== expected.length) continue;
    sawDecodableV1 = true;
    if (timingSafeEqual(candidate, expected)) {
      return verdict("standard-webhooks", true, "verified",
        "Signature matches the raw payload, id and timestamp.", { eventId: id });
    }
  }
  if (!sawV1 || !sawDecodableV1) {
    return verdict("standard-webhooks", false, "malformed_signature",
      "The webhook-signature header has no decodable v1 entry to check.");
  }
  return verdict("standard-webhooks", false, "signature_mismatch",
    "No v1 signature matches. Check the secret, and make sure the raw body was not re-serialised before verification.");
}

async function verifyStripe({ headers, rawBytes, secret, nowSeconds, toleranceSeconds }) {
  const header = headers["stripe-signature"];
  if (!header) {
    return verdict("stripe", false, "missing_headers",
      "Stripe-style verification needs the stripe-signature header.");
  }
  let timestamp = null;
  const candidates = [];
  for (const part of header.split(",")) {
    const [key, value] = part.split("=", 2);
    if (key === "t") timestamp = /^-?\d+(\.\d+)?$/.test(value ?? "") ? Number(value) : Number.NaN;
    if (key === "v1" && value) candidates.push(value);
  }
  if (timestamp === null || candidates.length === 0) {
    return verdict("stripe", false, "malformed_signature",
      "The stripe-signature header needs both t= and at least one v1= entry.");
  }
  const stale = checkTimestamp("stripe", timestamp, nowSeconds, toleranceSeconds);
  if (stale) return stale;

  const signed = concatBytes(encoder.encode(`${timestamp}.`), rawBytes);
  const expected = await hmacSha256(encoder.encode(secret), signed);
  for (const candidateHex of candidates) {
    const candidate = hexToBytes(candidateHex);
    if (candidate && timingSafeEqual(candidate, expected)) {
      return verdict("stripe", true, "verified",
        "Signature matches the raw payload and timestamp.");
    }
  }
  return verdict("stripe", false, "signature_mismatch",
    "No v1 signature matches. Check the endpoint secret and that the raw body was verified before JSON parsing.");
}

async function verifyGithub({ headers, rawBytes, secret }) {
  const header = headers["x-hub-signature-256"];
  if (!header) {
    return verdict("github", false, "missing_headers",
      "GitHub-style verification needs the x-hub-signature-256 header.");
  }
  if (!header.startsWith("sha256=")) {
    return verdict("github", false, "malformed_signature",
      "The x-hub-signature-256 header must start with sha256=.");
  }
  const candidate = hexToBytes(header.slice(7));
  if (!candidate || candidate.length !== 32) {
    return verdict("github", false, "malformed_signature",
      "The x-hub-signature-256 value is not valid hex.");
  }
  const expected = await hmacSha256(encoder.encode(secret), rawBytes);
  if (!timingSafeEqual(candidate, expected)) {
    return verdict("github", false, "signature_mismatch",
      "Signature does not match the raw payload. Check the webhook secret.");
  }
  return verdict("github", true, "verified",
    "Signature matches the raw payload. Note: this preset has no signed timestamp, so dedupe is the replay guard.",
    { eventId: headers["x-github-delivery"] ?? null });
}

const verifiers = {
  "standard-webhooks": verifyStandardWebhooks,
  stripe: verifyStripe,
  github: verifyGithub,
};

/**
 * Verify one event's signature and explain the verdict in plain language.
 * The verdict never contains the secret or the expected signature.
 */
export async function verifySignature({
  preset,
  headers,
  rawBody,
  secret,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = ingestDefaults.timestampToleranceSeconds,
}) {
  if (!verifiers[preset]) {
    return verdict(preset ?? null, false, "unknown_preset",
      `Unknown signature preset. Supported: ${signaturePresets.join(", ")}.`);
  }
  // `secret` may be one secret or [current, previous] during rotation:
  // either matching secret verifies (dual-overlap), a retired secret fails.
  const secrets = (Array.isArray(secret) ? secret : [secret])
    .filter((value) => typeof value === "string" && value.length > 0);
  if (secrets.length === 0) {
    return verdict(preset, false, "missing_secret",
      "No signing secret is configured for this source.");
  }
  const normalized = normalizeHeaders(headers);
  if (!normalized.ok) {
    return verdict(preset, false, normalized.code,
      normalized.code === "header_injection"
        ? `Header ${normalized.header} contains a line break and was rejected.`
        : `Header ${normalized.header} exceeds the ${ingestDefaults.maxHeaderBytes}-byte limit.`);
  }
  const rawBytes = toBytes(rawBody);
  let fallback = null;
  for (const candidateSecret of secrets) {
    const result = await verifiers[preset]({
      headers: normalized.headers,
      rawBytes,
      secret: candidateSecret,
      nowSeconds,
      toleranceSeconds,
    });
    if (result.ok) return result;
    // Header/timestamp problems are secret-independent: report at once.
    if (result.code !== "signature_mismatch" && result.code !== "malformed_secret") {
      return result;
    }
    // Prefer a plain mismatch over a malformed-secret complaint.
    if (!fallback || fallback.code === "malformed_secret") fallback = result;
  }
  return fallback;
}

/**
 * In-memory event store implementing the store-once interface.
 * The PostgreSQL store (packages/db) honours the same contract with a
 * unique (source_id, dedupe_key) constraint; insertOnce must be atomic.
 */
export function createMemoryEventStore() {
  const events = new Map();
  return {
    async insertOnce(event) {
      // No await between check and set: atomic under concurrent callers
      // in one JS realm (proven by the concurrent-ingest test).
      const key = `${event.sourceId}\n${event.dedupeKey}`;
      const existing = events.get(key);
      if (existing) return { inserted: false, event: existing };
      events.set(key, event);
      return { inserted: true, event };
    },
    async list() {
      return [...events.values()];
    },
    get size() {
      return events.size;
    },
  };
}

async function deriveDedupeKey({ preset, headers, rawBytes, verdictResult }) {
  if (verdictResult.eventId) return `${preset}:${verdictResult.eventId}`;
  if (preset === "stripe") {
    try {
      const parsed = JSON.parse(new TextDecoder().decode(rawBytes));
      if (parsed && typeof parsed.id === "string" && parsed.id) {
        return `stripe:${parsed.id}`;
      }
    } catch {
      // Non-JSON payloads fall through to the content hash.
    }
  }
  return `sha256:${await sha256Hex(rawBytes)}`;
}

/**
 * Ingest one raw event: payload cap first (cheap rejection), then
 * signature verification over raw bytes, then store-once dedupe.
 * Returns an HTTP-ready result; duplicates are absorbed, not errors.
 */
export async function ingestEvent({
  sourceId,
  preset,
  secret,
  headers,
  rawBody,
  store,
  nowSeconds = Math.floor(Date.now() / 1000),
  toleranceSeconds = ingestDefaults.timestampToleranceSeconds,
  maxPayloadBytes = ingestDefaults.maxPayloadBytes,
  receivedAt = new Date(nowSeconds * 1000).toISOString(),
}) {
  if (!sourceId || typeof sourceId !== "string") throw new TypeError("sourceId is required");
  if (!store || typeof store.insertOnce !== "function") {
    throw new TypeError("store with insertOnce() is required");
  }
  const rawBytes = toBytes(rawBody);

  if (rawBytes.length > maxPayloadBytes) {
    return {
      status: 413,
      accepted: false,
      duplicate: false,
      verdict: verdict(preset ?? null, false, "payload_too_large",
        `Payload is ${rawBytes.length} bytes, over the ${maxPayloadBytes}-byte cap. It was rejected before signature work.`),
    };
  }

  const normalized = normalizeHeaders(headers);
  const verdictResult = await verifySignature({
    preset, headers, rawBody: rawBytes, secret, nowSeconds, toleranceSeconds,
  });
  if (!verdictResult.ok) {
    const status = verdictResult.code === "signature_mismatch" ? 401 : 400;
    return { status, accepted: false, duplicate: false, verdict: verdictResult };
  }

  const dedupeKey = await deriveDedupeKey({
    preset,
    headers: normalized.ok ? normalized.headers : {},
    rawBytes,
    verdictResult,
  });
  const event = {
    id: `evt_${(await sha256Hex(encoder.encode(`${sourceId}\n${dedupeKey}`))).slice(0, 24)}`,
    sourceId,
    preset,
    dedupeKey,
    rawBody: rawBytes,
    payload: rawBytes,
    verdict: verdictResult,
    payloadBytes: rawBytes.length,
    receivedAt,
  };
  const { inserted, event: stored } = await store.insertOnce(event);
  return {
    status: inserted ? 202 : 200,
    accepted: true,
    duplicate: !inserted,
    event: stored,
    verdict: verdictResult,
  };
}
