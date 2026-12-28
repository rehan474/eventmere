// Passkey (WebAuthn) enrolment + assertion verification, platform-neutral.
// ES256 (P-256) credentials, attestation "none" enrolment after bootstrap:
// challenge is single-use and expiring, origin and RP ID are checked, the
// assertion signature is verified with WebCrypto, and the signature counter
// must increase (clone detection). No private key material ever reaches here.
import { randomToken, sha256Hex } from "./platform.mjs";

export const passkeyDefaults = Object.freeze({ challengeTtlMs: 5 * 60_000, timeoutMs: 60_000 });
const enc = new TextEncoder();
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export function base64UrlToBytes(value) {
  const pad = "=".repeat((4 - (value.length % 4)) % 4);
  const bin = atob(value.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function createChallengeStore({ ttlMs = passkeyDefaults.challengeTtlMs } = {}) {
  const challenges = new Map();
  return {
    issue(purpose, now = Date.now()) {
      const challenge = b64url(crypto.getRandomValues(new Uint8Array(32)));
      challenges.set(challenge, { purpose, expiresAt: now + ttlMs });
      return challenge;
    },
    consume(challenge, purpose, now = Date.now()) {
      const record = challenges.get(challenge);
      challenges.delete(challenge); // single use, even on failure
      return Boolean(record && record.purpose === purpose && record.expiresAt > now);
    },
  };
}

export function registrationOptions({ rpId, rpName = "Eventmere", userId, userName, challenge }) {
  if (!rpId || !userId || !challenge) throw new TypeError("rpId, userId and challenge are required");
  return { rp: { id: rpId, name: rpName },
    user: { id: b64url(enc.encode(userId)), name: userName ?? userId, displayName: userName ?? userId },
    challenge, pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    timeout: passkeyDefaults.timeoutMs, attestation: "none",
    authenticatorSelection: { residentKey: "preferred", userVerification: "preferred" } };
}
export function authenticationOptions({ rpId, challenge, credentialIds = [] }) {
  if (!rpId || !challenge) throw new TypeError("rpId and challenge are required");
  return { rpId, challenge, timeout: passkeyDefaults.timeoutMs, userVerification: "preferred",
    allowCredentials: credentialIds.map((id) => ({ type: "public-key", id })) };
}

function parseClientData(clientDataJSON) {
  try { return JSON.parse(new TextDecoder().decode(clientDataJSON)); } catch { return null; }
}
async function checkClientData({ clientDataJSON, type, challenge, origin, challengeStore, purpose, now }) {
  const data = parseClientData(clientDataJSON);
  if (!data || data.type !== type) return "wrong_client_data_type";
  if (data.challenge !== challenge) return "challenge_mismatch";
  if (data.origin !== origin) return "origin_mismatch";
  if (!challengeStore.consume(challenge, purpose, now)) return "challenge_expired_or_reused";
  return null;
}
async function checkAuthData(authenticatorData, rpId) {
  if (authenticatorData.length < 37) return { error: "authenticator_data_too_short" };
  const rpHash = new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(rpId)));
  if (!rpHash.every((b, i) => b === authenticatorData[i])) return { error: "rp_id_mismatch" };
  const flags = authenticatorData[32];
  if (!(flags & 0x01)) return { error: "user_presence_missing" };
  const counter = new DataView(authenticatorData.buffer, authenticatorData.byteOffset + 33, 4).getUint32(0);
  return { flags, counter, userVerified: Boolean(flags & 0x04) };
}

// Enrolment: browser returns credential id + SPKI/JWK public key (via
// getPublicKey()/getPublicKeyAlgorithm()); attestation format must be none.
export async function verifyRegistration({ credentialId, publicKeyJwk, clientDataJSON, authenticatorData,
  attestationFormat = "none", challenge, origin, rpId, challengeStore, now = Date.now() }) {
  if (attestationFormat !== "none") return { ok: false, code: "unsupported_attestation" };
  if (!credentialId || publicKeyJwk?.kty !== "EC" || publicKeyJwk?.crv !== "P-256")
    return { ok: false, code: "unsupported_credential" };
  const clientError = await checkClientData({ clientDataJSON, type: "webauthn.create",
    challenge, origin, challengeStore, purpose: "register", now });
  if (clientError) return { ok: false, code: clientError };
  const auth = await checkAuthData(authenticatorData, rpId);
  if (auth.error) return { ok: false, code: auth.error };
  return { ok: true, credential: { id: credentialId, publicKeyJwk, counter: auth.counter,
    userVerified: auth.userVerified, createdAt: now } };
}

// Assertion: signature is ECDSA P-256/SHA-256 over
// authenticatorData || SHA-256(clientDataJSON), DER-encoded by authenticators.
export async function verifyAssertion({ credential, clientDataJSON, authenticatorData, signature,
  challenge, origin, rpId, challengeStore, now = Date.now() }) {
  const clientError = await checkClientData({ clientDataJSON, type: "webauthn.get",
    challenge, origin, challengeStore, purpose: "authenticate", now });
  if (clientError) return { ok: false, code: clientError };
  const auth = await checkAuthData(authenticatorData, rpId);
  if (auth.error) return { ok: false, code: auth.error };
  if (auth.counter !== 0 && credential.counter !== 0 && auth.counter <= credential.counter)
    return { ok: false, code: "counter_not_increased" };
  const clientHash = new Uint8Array(await crypto.subtle.digest("SHA-256", clientDataJSON));
  const signed = new Uint8Array(authenticatorData.length + clientHash.length);
  signed.set(authenticatorData); signed.set(clientHash, authenticatorData.length);
  const key = await crypto.subtle.importKey("jwk", credential.publicKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(signature), signed);
  return ok ? { ok: true, counter: auth.counter, userVerified: auth.userVerified }
            : { ok: false, code: "signature_mismatch" };
}
export function derToRaw(der) {
  if (der.length === 64) return der; // already raw r||s (some platforms)
  let offset = 2;
  if (der[0] !== 0x30) throw new Error("invalid DER signature");
  const readInt = () => {
    if (der[offset] !== 0x02) throw new Error("invalid DER signature");
    const len = der[offset + 1];
    let value = der.slice(offset + 2, offset + 2 + len);
    offset += 2 + len;
    while (value.length > 32) value = value.slice(1);
    const out = new Uint8Array(32); out.set(value, 32 - value.length); return out;
  };
  const r = readInt(), s = readInt();
  const raw = new Uint8Array(64); raw.set(r); raw.set(s, 32); return raw;
}
export { randomToken, sha256Hex };
