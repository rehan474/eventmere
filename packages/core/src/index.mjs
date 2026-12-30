export const deliveryStates = [
  "pending",
  "claimed",
  "delivering",
  "succeeded",
  "retry_scheduled",
  "dead_lettered",
  "disabled_destination",
];

export const probeDefaults = Object.freeze({
  pollIntervalMs: 500,
  timeoutMs: 10_000,
});

const transitions = {
  pending: ["claimed", "disabled_destination"],
  claimed: ["delivering", "pending"],
  delivering: ["succeeded", "retry_scheduled", "dead_lettered", "disabled_destination"],
  retry_scheduled: ["claimed", "disabled_destination"],
  succeeded: [],
  dead_lettered: [],
  disabled_destination: [],
};

export function canTransition(from, to) {
  return Boolean(transitions[from]?.includes(to));
}

export function assertTransition(from, to) {
  if (!canTransition(from, to)) {
    throw new Error(`Invalid delivery transition: ${from} -> ${to}`);
  }
  return to;
}

export function deliveryOutcome(status) {
  if (status >= 200 && status < 300) return "succeeded";
  if (status === 410) return "disabled_destination";
  if (status === 408 || status === 429 || status >= 500) return "retry_scheduled";
  return "dead_lettered";
}

export function retryDelayMs(attempt, random = Math.random) {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new RangeError("attempt must be a positive integer");
  }
  const base = Math.min(60_000, 1_000 * 2 ** (attempt - 1));
  const jitter = Math.floor(base * 0.25 * random());
  return base + jitter;
}

export function evaluateObservedCount({ marker, expected, observed }) {
  if (!marker || typeof marker !== "string") throw new TypeError("marker is required");
  if (!Number.isInteger(expected) || expected < 0) throw new RangeError("expected must be a non-negative integer");
  if (!Number.isInteger(observed) || observed < 0) throw new RangeError("observed must be a non-negative integer");
  return {
    marker,
    expected,
    observed,
    passed: observed === expected,
    semantics: "observed-count",
  };
}

export function readProbeMarkers(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("probe payload must be an object");
  }
  const markers = payload.markers;
  if (!markers || typeof markers !== "object" || Array.isArray(markers)) {
    throw new TypeError("probe payload must contain a markers object");
  }
  for (const [marker, count] of Object.entries(markers)) {
    if (!Number.isInteger(count) || count < 0) {
      throw new TypeError(`probe marker ${marker} must be a non-negative integer count`);
    }
  }
  return { ...markers };
}

export function validateScenario(scenario) {
  if (!scenario || typeof scenario !== "object") throw new TypeError("scenario must be an object");
  if (scenario.version !== 1) throw new RangeError("only scenario version 1 is supported");
  if (!scenario.name || typeof scenario.name !== "string") throw new TypeError("scenario name is required");
  if (!Array.isArray(scenario.steps) || scenario.steps.length === 0) {
    throw new TypeError("scenario needs at least one step");
  }
  if (!Array.isArray(scenario.assertions)) throw new TypeError("scenario assertions must be an array");
  for (const assertion of scenario.assertions) {
    evaluateObservedCount({ marker: assertion.marker, expected: assertion.expected, observed: 0 });
  }
  if (scenario.probe !== undefined) {
    if (!scenario.probe || typeof scenario.probe !== "object" || Array.isArray(scenario.probe)) {
      throw new TypeError("scenario probe must be an object");
    }
    for (const key of ["pollIntervalMs", "timeoutMs"]) {
      const value = scenario.probe[key];
      if (value !== undefined && (!Number.isInteger(value) || value <= 0)) {
        throw new RangeError(`probe ${key} must be a positive integer`);
      }
    }
    const poll = scenario.probe.pollIntervalMs ?? probeDefaults.pollIntervalMs;
    const timeout = scenario.probe.timeoutMs ?? probeDefaults.timeoutMs;
    if (poll > timeout) throw new RangeError("probe pollIntervalMs must not exceed timeoutMs");
  }
  return scenario;
}

export function resolveProbeOptions(probe = {}) {
  const resolved = { ...probeDefaults, ...probe };
  validateScenario({ version: 1, name: "probe", steps: [{ type: "deliver", event: "probe" }], assertions: [], probe: resolved });
  return resolved;
}

export {
  ingestDefaults,
  signaturePresets,
  normalizeHeaders,
  verifySignature,
  createMemoryEventStore,
  ingestEvent,
} from "./ingest.mjs";

export { passkeyDefaults, createChallengeStore, registrationOptions, authenticationOptions,
  verifyRegistration, verifyAssertion, derToRaw, base64UrlToBytes } from "./passkey.mjs";
export { deliveryDefaults, isPrivateIp, validateDestinationUrl, parseRetryAfterMs,
  filterDeliveryHeaders, signDelivery, createMemoryDeliveryStore, attemptDelivery, runWorkerOnce } from "./delivery.mjs";
export { parseScenarioYaml, agentCallbackPack, createSampleHandler, runSimulation, runPack,
  runScenarioAgainstTarget, toJUnitXml } from "./scenario.mjs";
export { sha256Hex, randomToken, createScopedToken, verifyScopedToken, sessionCookie,
  csrfToken, verifyCsrf, createLoginThrottle, createRecoveryCodes, consumeRecoveryCode,
  mcpTools, redactPayload, createMcpHandler, parseTraceparent, newTraceparent,
  toOtlpPayload, queueMetrics, openApiSpec, createApiHandler } from "./platform.mjs";
