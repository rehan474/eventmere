import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  createMemoryEventStore,
  ingestDefaults,
  ingestEvent,
  verifySignature,
} from "../src/index.mjs";

const NOW = 1_800_000_000;
const BODY = JSON.stringify({ id: "evt_123", type: "job.completed" });

function standardHeaders(body, { id = "msg_1", timestamp = NOW, secret = "whsec_" + Buffer.from("topsecret").toString("base64") } = {}) {
  const key = Buffer.from(secret.slice(6), "base64");
  const sig = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return {
    secret,
    headers: {
      "webhook-id": id,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": `v1,${sig}`,
    },
  };
}

function stripeHeaders(body, { timestamp = NOW, secret = "whsec_testsecret" } = {}) {
  const sig = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return { secret, headers: { "stripe-signature": `t=${timestamp},v1=${sig}` } };
}

function githubHeaders(body, { secret = "githubsecret", delivery = "delivery-1" } = {}) {
  const sig = createHmac("sha256", secret).update(body).digest("hex");
  return {
    secret,
    headers: { "x-hub-signature-256": `sha256=${sig}`, "x-github-delivery": delivery },
  };
}

test("standard webhooks: valid signature verifies, dedupe absorbs the duplicate", async () => {
  const store = createMemoryEventStore();
  const { secret, headers } = standardHeaders(BODY);
  const input = { sourceId: "src_1", preset: "standard-webhooks", secret, headers, rawBody: BODY, store, nowSeconds: NOW };
  const first = await ingestEvent(input);
  assert.equal(first.status, 202);
  assert.equal(first.duplicate, false);
  assert.equal(first.verdict.code, "verified");
  const second = await ingestEvent(input);
  assert.equal(second.status, 200);
  assert.equal(second.duplicate, true);
  assert.equal(second.event.id, first.event.id);
  assert.equal(store.size, 1);
});

test("stripe and github presets verify and dedupe on their event ids", async () => {
  const store = createMemoryEventStore();
  const stripe = stripeHeaders(BODY);
  const s1 = await ingestEvent({ sourceId: "src_1", preset: "stripe", ...stripe, rawBody: BODY, store, nowSeconds: NOW });
  const s2 = await ingestEvent({ sourceId: "src_1", preset: "stripe", ...stripe, rawBody: BODY, store, nowSeconds: NOW });
  assert.equal(s1.status, 202);
  assert.equal(s2.duplicate, true);

  const github = githubHeaders(BODY);
  const g1 = await ingestEvent({ sourceId: "src_1", preset: "github", ...github, rawBody: BODY, store, nowSeconds: NOW });
  const g2 = await ingestEvent({ sourceId: "src_1", preset: "github", ...github, rawBody: BODY, store, nowSeconds: NOW });
  assert.equal(g1.status, 202);
  assert.equal(g2.duplicate, true);
  assert.equal(store.size, 2);
});

test("same dedupe key under a different source is a different event", async () => {
  const store = createMemoryEventStore();
  const { secret, headers } = standardHeaders(BODY);
  const base = { preset: "standard-webhooks", secret, headers, rawBody: BODY, store, nowSeconds: NOW };
  assert.equal((await ingestEvent({ ...base, sourceId: "src_a" })).duplicate, false);
  assert.equal((await ingestEvent({ ...base, sourceId: "src_b" })).duplicate, false);
  assert.equal(store.size, 2);
});

test("tampered body and wrong secret are 401 mismatches, nothing stored", async () => {
  const store = createMemoryEventStore();
  const { secret, headers } = standardHeaders(BODY);
  const tampered = await ingestEvent({
    sourceId: "src_1", preset: "standard-webhooks", secret, headers,
    rawBody: BODY.replace("completed", "failed"), store, nowSeconds: NOW,
  });
  assert.equal(tampered.status, 401);
  assert.equal(tampered.verdict.code, "signature_mismatch");

  const wrong = stripeHeaders(BODY, { secret: "whsec_wrong" });
  const verdict = await verifySignature({
    preset: "stripe", headers: wrong.headers, rawBody: BODY,
    secret: "whsec_right", nowSeconds: NOW,
  });
  assert.equal(verdict.ok, false);
  assert.equal(store.size, 0);
});

test("verification is over raw bytes: re-serialised JSON does not verify", async () => {
  const spaced = '{ "id": "evt_123",  "type": "job.completed" }';
  const { secret, headers } = githubHeaders(spaced);
  const raw = await verifySignature({ preset: "github", headers, rawBody: spaced, secret, nowSeconds: NOW });
  assert.equal(raw.ok, true);
  const reserialised = JSON.stringify(JSON.parse(spaced));
  const verdict = await verifySignature({ preset: "github", headers, rawBody: reserialised, secret, nowSeconds: NOW });
  assert.equal(verdict.ok, false);
});

test("stale and future timestamps are rejected with a plain explanation", async () => {
  for (const timestamp of [NOW - 301, NOW + 301]) {
    const { secret, headers } = standardHeaders(BODY, { timestamp });
    const verdict = await verifySignature({
      preset: "standard-webhooks", headers, rawBody: BODY, secret, nowSeconds: NOW,
    });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "timestamp_out_of_tolerance");
    assert.match(verdict.explanation, /replayed event or a clock problem/);
  }
  const edge = standardHeaders(BODY, { timestamp: NOW - 300 });
  const ok = await verifySignature({
    preset: "standard-webhooks", headers: edge.headers, rawBody: BODY,
    secret: edge.secret, nowSeconds: NOW,
  });
  assert.equal(ok.ok, true);
});

test("secret rotation: any matching v1 entry passes", async () => {
  const { secret, headers } = standardHeaders(BODY);
  const rotated = {
    ...headers,
    "webhook-signature": `v1,${Buffer.alloc(32).toString("base64")} ${headers["webhook-signature"]}`,
  };
  const verdict = await verifySignature({
    preset: "standard-webhooks", headers: rotated, rawBody: BODY, secret, nowSeconds: NOW,
  });
  assert.equal(verdict.ok, true);
});

test("missing and malformed headers explain themselves", async () => {
  const cases = [
    ["standard-webhooks", {}, "missing_headers"],
    ["stripe", { "stripe-signature": "garbage" }, "malformed_signature"],
    ["github", { "x-hub-signature-256": "sha1=abc" }, "malformed_signature"],
    ["github", { "x-hub-signature-256": "sha256=zz" }, "malformed_signature"],
    ["unknown", {}, "unknown_preset"],
  ];
  for (const [preset, headers, code] of cases) {
    const verdict = await verifySignature({ preset, headers, rawBody: BODY, secret: "s", nowSeconds: NOW });
    assert.equal(verdict.ok, false, preset);
    assert.equal(verdict.code, code, preset);
    assert.ok(verdict.explanation.length > 10);
  }
});

test("header injection and oversized headers are rejected before verification", async () => {
  const injected = await verifySignature({
    preset: "github",
    headers: { "x-hub-signature-256": "sha256=aa\r\nx-evil: 1" },
    rawBody: BODY, secret: "s", nowSeconds: NOW,
  });
  assert.equal(injected.code, "header_injection");

  const huge = await verifySignature({
    preset: "github",
    headers: { "x-hub-signature-256": `sha256=${"a".repeat(ingestDefaults.maxHeaderBytes)}` },
    rawBody: BODY, secret: "s", nowSeconds: NOW,
  });
  assert.equal(huge.code, "header_too_large");
});

test("payload cap: at-cap accepted, over-cap is 413 before signature work", async () => {
  const store = createMemoryEventStore();
  const atCap = "x".repeat(64);
  const { secret, headers } = githubHeaders(atCap);
  const ok = await ingestEvent({
    sourceId: "src_1", preset: "github", secret, headers, rawBody: atCap,
    store, nowSeconds: NOW, maxPayloadBytes: 64,
  });
  assert.equal(ok.status, 202);

  const over = await ingestEvent({
    sourceId: "src_1", preset: "github", secret: "wrong", headers: {},
    rawBody: "x".repeat(65), store, nowSeconds: NOW, maxPayloadBytes: 64,
  });
  assert.equal(over.status, 413);
  assert.equal(over.verdict.code, "payload_too_large");
  assert.equal(ingestDefaults.maxPayloadBytes, 256 * 1024);
});

test("header names are case-insensitive", async () => {
  const { secret, headers } = githubHeaders(BODY);
  const upper = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toUpperCase(), v]),
  );
  const verdict = await verifySignature({ preset: "github", headers: upper, rawBody: BODY, secret, nowSeconds: NOW });
  assert.equal(verdict.ok, true);
});

test("verdicts never leak the secret or expected signature", async () => {
  const { secret, headers } = standardHeaders(BODY);
  const verdict = await verifySignature({
    preset: "standard-webhooks", headers, rawBody: "tampered", secret, nowSeconds: NOW,
  });
  const serialised = JSON.stringify(verdict);
  assert.ok(!serialised.includes(secret));
  assert.ok(!serialised.includes(headers["webhook-signature"].slice(3)));
});
