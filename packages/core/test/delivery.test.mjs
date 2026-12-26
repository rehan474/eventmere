import { test } from "node:test";
import assert from "node:assert/strict";
import { isPrivateIp, validateDestinationUrl, parseRetryAfterMs, filterDeliveryHeaders,
  createMemoryDeliveryStore, runWorkerOnce } from "../src/delivery.mjs";

const publicResolve = async () => ["93.184.216.34"];
const okFetch = async () => ({ status: 200, headers: { get: () => null }, text: async () => "ok" });

test("ssrf: private, loopback, metadata and mapped IPs are blocked", async () => {
  for (const ip of ["127.0.0.1", "10.0.0.5", "172.16.1.1", "192.168.1.1", "169.254.169.254", "::1", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1"])
    assert.equal(isPrivateIp(ip), true, ip);
  assert.equal(isPrivateIp("93.184.216.34"), false);
  assert.equal((await validateDestinationUrl("http://example.com/hook", { resolve: publicResolve })).ok, false);
  assert.equal((await validateDestinationUrl("https://localhost/hook", { resolve: publicResolve })).reason, "blocked_hostname");
  assert.equal((await validateDestinationUrl("https://user:pass@example.com/hook", { resolve: publicResolve })).reason, "credentials_in_url");
  assert.equal((await validateDestinationUrl("https://example.com/hook", { resolve: async () => ["93.184.216.34", "10.0.0.1"] })).reason, "resolves_to_private_ip");
  assert.equal((await validateDestinationUrl("https://example.com/hook", { resolve: publicResolve })).ok, true);
});

test("retry-after is parsed and capped; header injection blocked", () => {
  assert.equal(parseRetryAfterMs("30", 0), 30_000);
  assert.equal(parseRetryAfterMs("99999", 0), 15 * 60_000);
  assert.equal(parseRetryAfterMs("nonsense", 0), null);
  assert.throws(() => filterDeliveryHeaders({ "x-eventmere-event": "a\r\nInjected: 1" }), /injection/);
  assert.deepEqual(filterDeliveryHeaders({ authorization: "Bearer x", "content-type": "application/json" }),
    { "content-type": "application/json" });
});

test("worker delivers, retries 5xx with backoff, DLQs other 4xx, disables on 410", async () => {
  const store = createMemoryDeliveryStore();
  store.enqueue({ eventId: "e1", destinationId: "d1", url: "https://example.com/hook", payload: "{}", now: 0 });
  let r = await runWorkerOnce(store, { fetchImpl: okFetch, resolve: publicResolve, now: 0 });
  assert.equal(r.delivery.status, "succeeded");

  store.enqueue({ eventId: "e2", destinationId: "d1", url: "https://example.com/hook", payload: "{}", now: 0 });
  r = await runWorkerOnce(store, { fetchImpl: async () => ({ status: 503, headers: { get: () => "5" }, text: async () => "" }), resolve: publicResolve, now: 0 });
  assert.equal(r.delivery.status, "retry_scheduled");
  assert.equal(r.delivery.nextAttemptAt, 5000);

  store.enqueue({ eventId: "e3", destinationId: "d2", url: "https://example.com/hook", payload: "{}", now: 0 });
  r = await runWorkerOnce(store, { fetchImpl: async () => ({ status: 400, headers: { get: () => null }, text: async () => "" }), resolve: publicResolve, now: 0 });
  assert.equal(r.delivery.status, "dead_lettered");
  assert.equal(store.listDlq({}).items.length, 1);

  store.enqueue({ eventId: "e4", destinationId: "d3", url: "https://example.com/hook", payload: "{}", now: 0 });
  r = await runWorkerOnce(store, { fetchImpl: async () => ({ status: 410, headers: { get: () => null }, text: async () => "" }), resolve: publicResolve, now: 0 });
  assert.equal(r.delivery.status, "disabled_destination");
  assert.equal(store.circuitState("d3").disabled, true);
});

test("redirects are never followed and ssrf destinations dead-letter", async () => {
  const store = createMemoryDeliveryStore();
  store.enqueue({ eventId: "e1", destinationId: "d1", url: "https://example.com/hook", payload: "{}", now: 0 });
  let r = await runWorkerOnce(store, { fetchImpl: async () => ({ status: 302, headers: { get: () => null }, text: async () => "" }), resolve: publicResolve, now: 0 });
  assert.equal(r.delivery.status, "dead_lettered");
  assert.equal(r.result.error, "redirect_not_followed");
  store.enqueue({ eventId: "e2", destinationId: "d1", url: "https://127.0.0.1/hook", payload: "{}", now: 0 });
  r = await runWorkerOnce(store, { fetchImpl: okFetch, resolve: publicResolve, now: 0 });
  assert.match(r.result.error, /ssrf_blocked/);
});

test("lease expiry reclaims, replay is linked and capped, bulk needs confirm", async () => {
  const store = createMemoryDeliveryStore();
  const d = store.enqueue({ eventId: "e1", destinationId: "d1", url: "https://example.com/hook", payload: "{}", now: 0 });
  const claimed = store.claim(0, 1000);
  assert.equal(claimed.id, d.id);
  assert.equal(store.claim(500), null);
  assert.equal(store.claim(2000).id, d.id); // lease expired, reclaimed
  store.beginDelivering(d.id);
  store.finish(d.id, "dead_lettered", { now: 2000 });
  const replay = store.replay(d.id, { now: 3000 });
  assert.equal(replay.replayOf, d.id);
  assert.equal(replay.status, "pending");
  assert.equal(store.get(d.id).status, "dead_lettered"); // terminal never resurrects
  assert.throws(() => store.replayBulk([d.id], {}), /confirmation/);
});
