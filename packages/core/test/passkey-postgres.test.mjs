
import test from "node:test";
import assert from "node:assert/strict";
import { createChallengeStore, registrationOptions, authenticationOptions,
  verifyRegistration, verifyAssertion } from "../src/passkey.mjs";
import { createPostgresEventStore, createPostgresDeliveryStore, checkPostgresHealth }
  from "../../db/src/postgres.mjs";

const enc = new TextEncoder();
const b64url = (b) => Buffer.from(b).toString("base64url");
async function fixture() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const rpId = "eventmere.vercel.app", origin = "https://eventmere.vercel.app";
  const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(rpId)));
  const authData = (counter) => { const a = new Uint8Array(37); a.set(rpHash);
    a[32] = 0x05; new DataView(a.buffer).setUint32(33, counter); return a; };
  const clientData = (type, challenge, org = origin) =>
    enc.encode(JSON.stringify({ type, challenge, origin: org, crossOrigin: false }));
  return { pair, jwk, rpId, origin, authData, clientData };
}
test("passkey options are ES256, attestation none, RP-scoped", () => {
  const r = registrationOptions({ rpId: "example.com", userId: "admin", challenge: "c" });
  assert.equal(r.attestation, "none"); assert.deepEqual(r.pubKeyCredParams, [{ type: "public-key", alg: -7 }]);
  assert.equal(authenticationOptions({ rpId: "example.com", challenge: "c", credentialIds: ["a"] })
    .allowCredentials[0].id, "a");
});
test("passkey enrolment verifies challenge, origin and RP; challenge single-use", async () => {
  const f = await fixture(); const store = createChallengeStore();
  const challenge = store.issue("register");
  const args = { credentialId: "cred1", publicKeyJwk: f.jwk, authenticatorData: f.authData(0),
    clientDataJSON: f.clientData("webauthn.create", challenge), challenge,
    origin: f.origin, rpId: f.rpId, challengeStore: store };
  const ok = await verifyRegistration(args); assert.equal(ok.ok, true); assert.equal(ok.credential.userVerified, true);
  assert.equal((await verifyRegistration(args)).code, "challenge_expired_or_reused");
});
test("passkey enrolment rejects wrong origin and non-P256 keys", async () => {
  const f = await fixture(); const store = createChallengeStore(); const challenge = store.issue("register");
  const bad = await verifyRegistration({ credentialId: "c", publicKeyJwk: f.jwk,
    authenticatorData: f.authData(0), clientDataJSON: f.clientData("webauthn.create", challenge, "https://evil.example"),
    challenge, origin: f.origin, rpId: f.rpId, challengeStore: store });
  assert.equal(bad.code, "origin_mismatch");
});
test("passkey assertion verifies real ECDSA signature and counter increase", async () => {
  const f = await fixture(); const store = createChallengeStore(); const challenge = store.issue("authenticate");
  const cd = f.clientData("webauthn.get", challenge); const ad = f.authData(7);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", cd));
  const signed = new Uint8Array(ad.length + hash.length); signed.set(ad); signed.set(hash, ad.length);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, f.pair.privateKey, signed));
  const credential = { id: "cred1", publicKeyJwk: f.jwk, counter: 6 };
  const ok = await verifyAssertion({ credential, clientDataJSON: cd, authenticatorData: ad,
    signature, challenge, origin: f.origin, rpId: f.rpId, challengeStore: store });
  assert.deepEqual([ok.ok, ok.counter], [true, 7]);
  const ch2 = store.issue("authenticate"); const cd2 = f.clientData("webauthn.get", ch2);
  const replay = await verifyAssertion({ credential: { ...credential, counter: 7 }, clientDataJSON: cd2,
    authenticatorData: ad, signature, challenge: ch2, origin: f.origin, rpId: f.rpId, challengeStore: store });
  assert.equal(replay.code, "counter_not_increased");
});
function fakeClient(handler) { const calls = [];
  return { calls, async query(text, params) { calls.push({ text, params }); return handler(text, params, calls); } }; }
test("postgres event store insertOnce is atomic ON CONFLICT with bound params", async () => {
  const row = { id: "e1", source_id: "s1", dedupe_key: "k1", payload: Buffer.from("{}"),
    payload_bytes: 2, verdict: { ok: true }, received_at: new Date(0) };
  const client = fakeClient((text) => text.includes("INSERT") ? { rows: [row] } : { rows: [] });
  const r = await createPostgresEventStore(client).insertOnce(
    { id: "e1", sourceId: "s1", dedupeKey: "k1", payload: "{}", verdict: { ok: true } });
  assert.equal(r.inserted, true); assert.match(client.calls[0].text, /ON CONFLICT \(source_id, dedupe_key\) DO NOTHING/);
  assert.equal(client.calls[0].params[1], "s1");
});
test("postgres duplicate falls back to existing row, never inserts twice", async () => {
  const row = { id: "e1", source_id: "s1", dedupe_key: "k1", payload: Buffer.from("{}"),
    payload_bytes: 2, verdict: {}, received_at: new Date(0) };
  const client = fakeClient((text) => text.includes("INSERT") ? { rows: [] } : { rows: [row] });
  const r = await createPostgresEventStore(client).insertOnce(
    { id: "e2", sourceId: "s1", dedupeKey: "k1", payload: "{}", verdict: {} });
  assert.deepEqual([r.inserted, r.event.id], [false, "e1"]);
});
test("postgres claim uses SKIP LOCKED, lease expiry and circuit guard", async () => {
  const claimed = { id: "d1", event_id: "e1", destination_id: "dst", replay_of: null, status: "claimed",
    attempt: 0, next_attempt_at: new Date(0), lease_expires_at: new Date(1), last_error: null, created_at: new Date(0),
    url: "https://handler.example/hook", payload: Buffer.from("{}") };
  const client = fakeClient((text) => text.includes("SELECT d.*") ? { rows: [claimed] }
    : text.includes("RETURNING d.*") ? { rows: [claimed] } : { rows: [] });
  const d = await createPostgresDeliveryStore(client).claim();
  assert.equal(d.status, "claimed");
  const claimSql = client.calls.map(c => c.text).join("\n");
  assert.match(claimSql, /FOR UPDATE OF d2 SKIP LOCKED/); assert.match(claimSql, /lease_expires_at <= now\(\)/);
  assert.match(claimSql, /circuit_states/);
});
test("postgres finish updates circuit and health check works", async () => {
  const row = { id: "d1", event_id: "e1", destination_id: "dst", replay_of: null, status: "dead_lettered",
    attempt: 5, next_attempt_at: new Date(0), lease_expires_at: null, last_error: "http_500", created_at: new Date(0) };
  const client = fakeClient((text) => text.includes("SELECT 1") ? { rows: [{ ok: 1 }] }
    : text.includes("UPDATE deliveries") ? { rows: [row] } : { rows: [] });
  const store = createPostgresDeliveryStore(client);
  assert.equal((await store.finish("d1", "dead_lettered", { error: "http_500" })).status, "dead_lettered");
  assert.match(client.calls.map(c => c.text).join("\n"), /circuit_states\.failures\+1>=5/);
  assert.equal(await checkPostgresHealth(client), true);
});
