import test from "node:test";
import assert from "node:assert/strict";
import {
  assertTransition,
  canTransition,
  deliveryOutcome,
  evaluateObservedCount,
  probeDefaults,
  readProbeMarkers,
  resolveProbeOptions,
  retryDelayMs,
  validateScenario,
} from "../src/index.mjs";

test("delivery state machine allows the happy path and rejects resurrection", () => {
  assert.equal(canTransition("pending", "claimed"), true);
  assert.equal(assertTransition("delivering", "succeeded"), "succeeded");
  assert.throws(() => assertTransition("succeeded", "pending"), /Invalid delivery transition/);
});

test("delivery outcome follows the published retry policy", () => {
  assert.equal(deliveryOutcome(204), "succeeded");
  assert.equal(deliveryOutcome(429), "retry_scheduled");
  assert.equal(deliveryOutcome(503), "retry_scheduled");
  assert.equal(deliveryOutcome(410), "disabled_destination");
  assert.equal(deliveryOutcome(400), "dead_lettered");
});

test("retry delay backs off with bounded jitter", () => {
  assert.equal(retryDelayMs(1, () => 0), 1000);
  assert.equal(retryDelayMs(3, () => 1), 5000);
  assert.equal(retryDelayMs(20, () => 0), 60000);
  assert.throws(() => retryDelayMs(0), /positive integer/);
});

test("assertions use observed counts only", () => {
  assert.deepEqual(
    evaluateObservedCount({ marker: "job-completed", expected: 1, observed: 1 }),
    { marker: "job-completed", expected: 1, observed: 1, passed: true, semantics: "observed-count" },
  );
  assert.equal(evaluateObservedCount({ marker: "job-completed", expected: 1, observed: 2 }).passed, false);
});

test("probe markers are validated", () => {
  assert.deepEqual(readProbeMarkers({ markers: { "job-completed": 1 } }), { "job-completed": 1 });
  assert.throws(() => readProbeMarkers({ markers: { "job-completed": -1 } }), /non-negative integer/);
  assert.throws(() => readProbeMarkers({}), /markers object/);
});

test("scenario validation requires version, steps, and valid assertions", () => {
  const scenario = {
    version: 1,
    name: "duplicate completion is absorbed",
    steps: [{ type: "duplicate", event: "job.completed" }],
    assertions: [{ marker: "job-completed", expected: 1 }],
  };
  assert.equal(validateScenario(scenario), scenario);
  assert.throws(() => validateScenario({ ...scenario, version: 2 }), /version 1/);
  assert.throws(() => validateScenario({ ...scenario, steps: [] }), /at least one step/);
});

test("probe defaults are explicit: poll 500ms, timeout 10s", () => {
  assert.deepEqual(probeDefaults, { pollIntervalMs: 500, timeoutMs: 10000 });
  assert.deepEqual(resolveProbeOptions(), { pollIntervalMs: 500, timeoutMs: 10000 });
  assert.deepEqual(resolveProbeOptions({ timeoutMs: 2000 }), { pollIntervalMs: 500, timeoutMs: 2000 });
  assert.throws(() => resolveProbeOptions({ pollIntervalMs: 0 }), /positive integer/);
  assert.throws(() => resolveProbeOptions({ pollIntervalMs: 20000 }), /must not exceed/);
});

test("every delivery state transition is explicit", () => {
  const allowed = {
    pending: ["claimed", "disabled_destination"],
    claimed: ["delivering", "pending"],
    delivering: ["succeeded", "retry_scheduled", "dead_lettered", "disabled_destination"],
    retry_scheduled: ["claimed", "disabled_destination"],
    succeeded: [],
    dead_lettered: [],
    disabled_destination: [],
  };
  for (const [from, targets] of Object.entries(allowed)) {
    for (const to of Object.keys(allowed)) {
      assert.equal(canTransition(from, to), targets.includes(to), `${from} -> ${to}`);
    }
  }
});
