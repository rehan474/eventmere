import test from "node:test";
import assert from "node:assert/strict";
import { runSandbox } from "../../../apps/web/api/sandbox.mjs";

test("hosted sandbox runs the full callback pack, stateless", () => {
  const { status, json } = runSandbox();
  assert.equal(status, 200);
  assert.equal(json.passed, true);
  assert.equal(json.results.length, 6);
  assert.equal(json.stored, false);
  assert.equal(json.outbound, false);
  assert.equal(json.semantics, "observed-count");
});
test("hosted sandbox runs one named scenario and rejects unknown names", () => {
  const one = runSandbox({ scenario: "duplicate completion is absorbed" });
  assert.equal(one.json.results.length, 1);
  assert.equal(one.json.results[0].assertions[0].observed, 1);
  const bad = runSandbox({ scenario: "nope" });
  assert.equal(bad.status, 400);
  assert.ok(bad.json.scenarios.length === 6);
});
