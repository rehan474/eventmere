import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseScenarioYaml, agentCallbackPack, runSimulation, runScenarioAgainstTarget, toJUnitXml } from "../src/scenario.mjs";
import { createScopedToken, verifyScopedToken, sessionCookie, csrfToken, verifyCsrf,
  createLoginThrottle, createRecoveryCodes, consumeRecoveryCode, createMcpHandler,
  redactPayload, parseTraceparent, newTraceparent, toOtlpPayload, queueMetrics,
  openApiSpec, createApiHandler } from "../src/platform.mjs";
import { createMemoryDeliveryStore } from "../src/delivery.mjs";
import { createMemoryEventStore } from "../src/ingest.mjs";

test("scenario YAML parses the shipped example", async () => {
  const yaml = await readFile(new URL("../../../examples/scenarios/duplicate-completion.yaml", import.meta.url), "utf8");
  const s = parseScenarioYaml(yaml);
  assert.equal(s.name, "duplicate completion is absorbed");
  assert.equal(s.steps.length, 2);
  assert.equal(s.probe.pollIntervalMs, 500);
  assert.equal(runSimulation(s).passed, true);
});

test("agent-callback pack: all six scenarios pass in the simulator", () => {
  assert.equal(agentCallbackPack.length, 6);
  for (const s of agentCallbackPack) {
    const r = runSimulation(s);
    assert.equal(r.passed, true, `${s.name}: ${JSON.stringify(r.assertions)}`);
    assert.equal(r.semantics, "observed-count");
  }
});

test("runner polls the probe contract and reports exit code + JUnit", async () => {
  let probes = 0;
  const fetchImpl = async (url) => url.endsWith("/probe")
    ? { json: async () => ({ markers: { "job-completed": ++probes >= 2 ? 1 : 0 } }) }
    : { status: 200 };
  const r = await runScenarioAgainstTarget(agentCallbackPack[0],
    { targetUrl: "http://localhost:9/hook", probeUrl: "http://localhost:9/probe", fetchImpl, sleepImpl: async () => {} });
  assert.equal(r.passed, true);
  assert.equal(r.exitCode, 0);
  const xml = toJUnitXml([r, { name: "bad <one>", passed: false, assertions: [{ marker: "m", expected: 1, observed: 2 }] }]);
  assert.match(xml, /tests="2" failures="1"/);
  assert.match(xml, /bad &lt;one&gt;/);
});

test("scoped tokens, session cookie, csrf, throttle, recovery codes", async () => {
  const { token, record } = await createScopedToken({ scopes: ["read"] });
  assert.equal(await verifyScopedToken(token, record, "read"), true);
  assert.equal(await verifyScopedToken(token, record, "write"), false);
  assert.equal(await verifyScopedToken("em_wrong", record, "read"), false);
  assert.match(sessionCookie("s1"), /HttpOnly.*SameSite=Lax.*Secure/);
  const csrf = await csrfToken("s1", "secret");
  assert.equal(await verifyCsrf("s1", "secret", csrf), true);
  assert.equal(await verifyCsrf("s1", "secret", "nope"), false);
  const throttle = createLoginThrottle({ maxFailures: 2 });
  throttle.recordFailure("ip", 0); throttle.recordFailure("ip", 1);
  assert.equal(throttle.allowed("ip", 2), false);
  const { codes, hashes } = await createRecoveryCodes(2);
  const used = await consumeRecoveryCode(codes[0], hashes);
  assert.equal(used.ok, true);
  assert.equal((await consumeRecoveryCode(codes[0], used.hashes)).ok, false);
});

test("mcp tools enforce scope, redact payloads, simulate sandbox", async () => {
  const { token, record } = await createScopedToken({ scopes: ["read", "simulate"] });
  const deliveryStore = createMemoryDeliveryStore();
  const handler = createMcpHandler({ eventStore: createMemoryEventStore(), deliveryStore,
    runSimulation, pack: agentCallbackPack, tokenRecord: record });
  const list = await handler({ id: 1, method: "tools/list" }, { token });
  assert.equal(list.result.tools.length, 4);
  const denied = await handler({ id: 2, method: "tools/call", params: { name: "list_dlq" } }, { token: "em_bad" });
  assert.equal(denied.error.code, -32001);
  const sim = await handler({ id: 3, method: "tools/call", params: { name: "run_sandbox_scenario", arguments: {} } }, { token });
  assert.equal(sim.result.passed, true);
  assert.match(redactPayload('{"secret":"abc123"}').text, /redacted/);
  assert.equal(redactPayload("x".repeat(3000)).truncated, true);
});

test("otel traceparent, otlp payload, queue metrics from real rows", () => {
  const tp = newTraceparent();
  const parsed = parseTraceparent(tp);
  assert.ok(parsed.traceId);
  assert.equal(parseTraceparent("garbage"), null);
  const payload = toOtlpPayload([{ traceId: parsed.traceId, spanId: parsed.spanId, name: "deliver", startMs: 1, endMs: 2 }]);
  assert.equal(payload.resourceSpans[0].scopeSpans[0].spans[0].name, "deliver");
  assert.deepEqual(queueMetrics([{ status: "pending" }, { status: "pending" }, { status: "dead_lettered" }]),
    { total: 3, byStatus: { pending: 2, dead_lettered: 1 } });
});

test("api handler: health, openapi, replay auth + idempotency", async () => {
  const { token, record } = await createScopedToken({ scopes: ["write"] });
  const deliveryStore = createMemoryDeliveryStore();
  const d = deliveryStore.enqueue({ eventId: "e1", destinationId: "d1", url: "https://example.com/h", payload: "{}", now: 0 });
  deliveryStore.claim(0); deliveryStore.beginDelivering(d.id); deliveryStore.finish(d.id, "dead_lettered", { now: 0 });
  const api = createApiHandler({ eventStore: createMemoryEventStore(), deliveryStore, tokenRecord: record });
  assert.equal((await api({ method: "GET", path: "/healthz" })).status, 200);
  assert.equal((await api({ method: "GET", path: "/api/openapi.json" })).body.openapi, "3.1.0");
  assert.equal(openApiSpec.info.version, "0.1.0");
  const noAuth = await api({ method: "POST", path: `/api/deliveries/${d.id}/replay`, headers: {} });
  assert.equal(noAuth.status, 401);
  const headers = { authorization: `Bearer ${token}`, "idempotency-key": "k1" };
  const first = await api({ method: "POST", path: `/api/deliveries/${d.id}/replay`, headers });
  const second = await api({ method: "POST", path: `/api/deliveries/${d.id}/replay`, headers });
  assert.equal(first.status, 202);
  assert.equal(second.body.replayDeliveryId, first.body.replayDeliveryId);
});
