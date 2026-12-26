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

// --- Aquila M1 proof: concurrent / replay / rotation / malformed /
// --- oversize / no-secrets. Test list mirrored in docs/proof-pack.md.

test("concurrent duplicates: 25 parallel deliveries store exactly one event", async () => {
  const store = createMemoryEventStore();
  const { secret, headers } = standardHeaders(BODY);
  const input = { sourceId: "src_1", preset: "standard-webhooks", secret, headers, rawBody: BODY, store, nowSeconds: NOW };
  const results = await Promise.all(Array.from({ length: 25 }, () => ingestEvent(input)));
  assert.equal(results.filter((r) => r.status === 202).length, 1);
  assert.equal(results.filter((r) => r.status === 200 && r.duplicate).length, 24);
  assert.equal(new Set(results.map((r) => r.event.id)).size, 1);
  assert.equal(store.size, 1);
});

test("concurrent distinct events all insert", async () => {
  const store = createMemoryEventStore();
  const jobs = Array.from({ length: 10 }, (_, i) => {
    const { secret, headers } = standardHeaders(BODY, { id: `msg_${i}` });
    return ingestEvent({ sourceId: "src_1", preset: "standard-webhooks", secret, headers, rawBody: BODY, store, nowSeconds: NOW });
  });
  const results = await Promise.all(jobs);
  assert.ok(results.every((r) => r.status === 202 && !r.duplicate));
  assert.equal(store.size, 10);
});

test("replay: stale signed event is rejected and stores nothing", async () => {
  const store = createMemoryEventStore();
  const { secret, headers } = standardHeaders(BODY, { timestamp: NOW - 3600 });
  const replayed = await ingestEvent({
    sourceId: "src_1", preset: "standard-webhooks", secret, headers,
    rawBody: BODY, store, nowSeconds: NOW,
  });
  assert.equal(replayed.accepted, false);
  assert.equal(replayed.verdict.code, "timestamp_out_of_tolerance");
  assert.equal(store.size, 0);
});

test("replay: same id with a different valid body is absorbed, original kept", async () => {
  const store = createMemoryEventStore();
  const first = standardHeaders(BODY, { id: "msg_replay" });
  const a = await ingestEvent({ sourceId: "src_1", preset: "standard-webhooks", ...first, rawBody: BODY, store, nowSeconds: NOW });
  const otherBody = JSON.stringify({ id: "evt_123", type: "job.failed" });
  const second = standardHeaders(otherBody, { id: "msg_replay" });
  const b = await ingestEvent({ sourceId: "src_1", preset: "standard-webhooks", ...second, rawBody: otherBody, store, nowSeconds: NOW });
  assert.equal(a.status, 202);
  assert.equal(b.status, 200);
  assert.equal(b.duplicate, true);
  assert.equal(new TextDecoder().decode(b.event.rawBody), BODY);
  assert.equal(store.size, 1);
});

test("rotation dual-overlap: old and new secrets both verify, retired fails", async () => {
  const oldStd = standardHeaders(BODY, { secret: "whsec_" + Buffer.from("oldsecret").toString("base64") });
  const newStd = standardHeaders(BODY, { secret: "whsec_" + Buffer.from("newsecret").toString("base64") });
  const secrets = [newStd.secret, oldStd.secret];
  for (const signed of [oldStd, newStd]) {
    const verdict = await verifySignature({
      preset: "standard-webhooks", headers: signed.headers, rawBody: BODY, secret: secrets, nowSeconds: NOW,
    });
    assert.equal(verdict.ok, true);
  }
  const retired = await verifySignature({
    preset: "standard-webhooks", headers: oldStd.headers, rawBody: BODY,
    secret: [newStd.secret], nowSeconds: NOW,
  });
  assert.equal(retired.ok, false);
  assert.equal(retired.code, "signature_mismatch");

  const stripeOld = stripeHeaders(BODY, { secret: "whsec_old" });
  const stripeVerdict = await verifySignature({
    preset: "stripe", headers: stripeOld.headers, rawBody: BODY,
    secret: ["whsec_new", "whsec_old"], nowSeconds: NOW,
  });
  assert.equal(stripeVerdict.ok, true);

  const ghOld = githubHeaders(BODY, { secret: "old-gh" });
  const ghVerdict = await verifySignature({
    preset: "github", headers: ghOld.headers, rawBody: BODY,
    secret: ["new-gh", "old-gh"], nowSeconds: NOW,
  });
  assert.equal(ghVerdict.ok, true);
});

test("rotation: stripe header with several v1 entries, any match passes", async () => {
  const { secret, headers } = stripeHeaders(BODY);
  const multi = { "stripe-signature": `${headers["stripe-signature"]},v1=${"0".repeat(64)}` };
  const verdict = await verifySignature({ preset: "stripe", headers: multi, rawBody: BODY, secret, nowSeconds: NOW });
  assert.equal(verdict.ok, true);
});

test("malformed matrix: bad timestamps, undecodable signatures, short hex, empty secrets", async () => {
  const cases = [
    ["stripe", { "stripe-signature": `t=abc,v1=${"a".repeat(64)}` }, "s", "malformed_timestamp"],
    ["stripe", { "stripe-signature": `t=,v1=${"a".repeat(64)}` }, "s", "malformed_timestamp"],
    ["stripe", { "stripe-signature": `t=${NOW}` }, "s", "malformed_signature"],
    ["standard-webhooks", {
      "webhook-id": "m", "webhook-timestamp": String(NOW),
      "webhook-signature": "v1,!!!not-base64!!! v2,AAAA",
    }, "whsec_" + Buffer.from("x").toString("base64"), "malformed_signature"],
    ["standard-webhooks", {
      "webhook-id": "m", "webhook-timestamp": "soon",
      "webhook-signature": "v1,AAAA",
    }, "whsec_" + Buffer.from("x").toString("base64"), "malformed_timestamp"],
    ["github", { "x-hub-signature-256": "sha256=aabb" }, "s", "malformed_signature"],
    ["github", { "x-hub-signature-256": ["sha256=aa"] }, "s", "missing_headers"],
    ["github", {}, [], "missing_secret"],
    ["github", {}, ["", null], "missing_secret"],
  ];
  for (const [preset, headers, secret, code] of cases) {
    const verdict = await verifySignature({ preset, headers, rawBody: BODY, secret, nowSeconds: NOW });
    assert.equal(verdict.ok, false, `${preset} ${code}`);
    assert.equal(verdict.code, code, `${preset} expected ${code}, got ${verdict.code}`);
  }
});

test("malformed payloads: non-JSON stripe body dedupes by content hash, empty body verifies", async () => {
  const store = createMemoryEventStore();
  const plain = "not json at all";
  const stripe = stripeHeaders(plain);
  const a = await ingestEvent({ sourceId: "src_1", preset: "stripe", ...stripe, rawBody: plain, store, nowSeconds: NOW });
  const b = await ingestEvent({ sourceId: "src_1", preset: "stripe", ...stripe, rawBody: plain, store, nowSeconds: NOW });
  assert.equal(a.status, 202);
  assert.match(a.event.dedupeKey, /^sha256:/);
  assert.equal(b.duplicate, true);

  const gh = githubHeaders("");
  const empty = await ingestEvent({ sourceId: "src_1", preset: "github", ...gh, rawBody: "", store, nowSeconds: NOW });
  assert.equal(empty.status, 202);
  assert.equal(empty.event.payloadBytes, 0);
});

test("oversize: default 256KB cap rejects cap+1 with 413, header at cap is not too large", async () => {
  const store = createMemoryEventStore();
  const over = await ingestEvent({
    sourceId: "src_1", preset: "github", secret: "s", headers: {},
    rawBody: "x".repeat(ingestDefaults.maxPayloadBytes + 1),
    store, nowSeconds: NOW,
  });
  assert.equal(over.status, 413);
  assert.equal(store.size, 0);

  const atCapHeader = `sha256=${"a".repeat(ingestDefaults.maxHeaderBytes - 7)}`;
  const verdict = await verifySignature({
    preset: "github", headers: { "x-hub-signature-256": atCapHeader },
    rawBody: BODY, secret: "s", nowSeconds: NOW,
  });
  assert.notEqual(verdict.code, "header_too_large");
});

test("no-secrets: no verdict, result or stored event contains any configured secret", async () => {
  const store = createMemoryEventStore();
  const secrets = ["whsec_" + Buffer.from("supersecretvalue").toString("base64"), "whsec_previousvalue"];
  const { headers } = standardHeaders(BODY, { secret: secrets[0] });
  const ok = await ingestEvent({
    sourceId: "src_1", preset: "standard-webhooks", secret: secrets,
    headers, rawBody: BODY, store, nowSeconds: NOW,
  });
  assert.equal(ok.status, 202);
  const bad = await ingestEvent({
    sourceId: "src_1", preset: "standard-webhooks", secret: secrets,
    headers, rawBody: "tampered", store, nowSeconds: NOW,
  });
  assert.equal(bad.status, 401);
  for (const secret of secrets) {
    assert.ok(!JSON.stringify(ok.verdict).includes(secret));
    assert.ok(!JSON.stringify(bad).includes(secret));
    assert.ok(!JSON.stringify({ ...ok.event, rawBody: undefined }).includes(secret));
    assert.ok(!new TextDecoder().decode(ok.event.rawBody).includes(secret));
  }
});
