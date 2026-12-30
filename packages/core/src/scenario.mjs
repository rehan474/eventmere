// M3 scenario-as-code: YAML subset parser, agent-callback pack, in-browser
// simulator (zero outbound), local/CI runner with probe polling, JUnit XML.
import { evaluateObservedCount, readProbeMarkers, resolveProbeOptions, validateScenario } from "./index.mjs";

// Minimal YAML subset: maps, lists of maps, scalars. Enough for scenario
// files; anything outside the subset is a loud parse error, never a guess.
export function parseScenarioYaml(text) {
  const lines = text.split("\n").filter((l) => l.trim() && !l.trim().startsWith("#"));
  let i = 0;
  const indentOf = (l) => l.length - l.trimStart().length;
  const scalar = (v) => {
    v = v.trim().replace(/^["']|["']$/g, "");
    if (/^-?\d+$/.test(v)) return Number(v);
    if (v === "true") return true;
    if (v === "false") return false;
    return v;
  };
  function parseBlock(indent) {
    if (i >= lines.length) return null;
    if (lines[i].trimStart().startsWith("- ")) {
      const arr = [];
      while (i < lines.length && indentOf(lines[i]) === indent && lines[i].trimStart().startsWith("- ")) {
        const rest = lines[i].trimStart().slice(2);
        if (rest.includes(": ")) {
          const obj = {};
          const [k, v] = rest.split(/: (.+)/s);
          obj[k.trim()] = scalar(v); i++;
          while (i < lines.length && indentOf(lines[i]) > indent) {
            const [k2, v2] = lines[i].trim().split(/: (.+)/s);
            if (v2 === undefined) throw new Error(`unsupported YAML near: ${lines[i].trim()}`);
            obj[k2.trim()] = scalar(v2); i++;
          }
          arr.push(obj);
        } else { arr.push(scalar(rest)); i++; }
      }
      return arr;
    }
    const obj = {};
    while (i < lines.length && indentOf(lines[i]) === indent && !lines[i].trimStart().startsWith("- ")) {
      const m = lines[i].trim().match(/^([\w-]+):(.*)$/);
      if (!m) throw new Error(`unsupported YAML near: ${lines[i].trim()}`);
      const [, key, rest] = m; i++;
      obj[key] = rest.trim() ? scalar(rest) : parseBlock(indentOf(lines[i] ?? ""));
    }
    return obj;
  }
  const parsed = parseBlock(0);
  return validateScenario(parsed);
}

export const agentCallbackPack = Object.freeze([
  { version: 1, name: "duplicate completion is absorbed", steps: [
      { type: "deliver", event: "job.completed" }, { type: "duplicate", event: "job.completed" }],
    assertions: [{ marker: "job-completed", expected: 1 }] },
  { version: 1, name: "out-of-order progress does not regress state", steps: [
      { type: "deliver", event: "job.progress", progress: 80 },
      { type: "deliver", event: "job.progress", progress: 40 }],
    assertions: [{ marker: "progress-regressed", expected: 0 }] },
  { version: 1, name: "callback after cancellation is ignored", steps: [
      { type: "deliver", event: "job.cancelled" }, { type: "deliver", event: "job.completed" }],
    assertions: [{ marker: "job-completed", expected: 0 }] },
  { version: 1, name: "stale replay is rejected", steps: [
      { type: "deliver", event: "job.completed" }, { type: "stale-replay", event: "job.completed" }],
    assertions: [{ marker: "job-completed", expected: 1 }] },
  { version: 1, name: "thin payload reconciles against authoritative state", steps: [
      { type: "deliver", event: "job.completed", thin: true },
      { type: "duplicate", event: "job.completed", thin: true }],
    assertions: [{ marker: "state-fetched", expected: 1 }, { marker: "job-completed", expected: 1 }] },
  { version: 1, name: "requires-action idle does not complete the job", steps: [
      { type: "deliver", event: "job.requires_action" }],
    assertions: [{ marker: "job-completed", expected: 0 }, { marker: "awaiting-action", expected: 1 }] },
]);

// Reference handler model used by the simulator and the sample handler.
// It dedupes by event id, never regresses progress, ignores completion
// after cancellation, and fetches authoritative state for thin payloads.
export function createSampleHandler() {
  const seen = new Set(); const markers = {};
  let cancelled = false, progress = 0;
  const bump = (m) => { markers[m] = (markers[m] ?? 0) + 1; };
  return {
    markers: () => ({ ...markers }),
    handle(step) {
      const id = step.id ?? `${step.event}:${step.progress ?? ""}:${step.thin ? "thin" : "full"}`;
      if (step.type === "stale-replay") return { accepted: false, reason: "stale timestamp rejected" };
      if (seen.has(id) && step.type === "duplicate") return { accepted: false, reason: "duplicate absorbed" };
      seen.add(id);
      if (step.event === "job.cancelled") { cancelled = true; bump("job-cancelled"); }
      else if (step.event === "job.completed") {
        if (cancelled) return { accepted: false, reason: "ignored after cancellation" };
        if (step.thin && !markers["state-fetched"]) bump("state-fetched");
        if (!markers["job-completed"]) bump("job-completed");
        else return { accepted: false, reason: "duplicate absorbed" };
      } else if (step.event === "job.progress") {
        if ((step.progress ?? 0) < progress) return { accepted: false, reason: "progress not regressed" };
        progress = step.progress ?? progress; bump("progress-applied");
      } else if (step.event === "job.requires_action") bump("awaiting-action");
      return { accepted: true };
    },
  };
}

export function runSimulation(scenario, handler = createSampleHandler()) {
  validateScenario(scenario);
  const log = scenario.steps.map((step) => ({ step, ...handler.handle(step) }));
  const markers = handler.markers();
  const assertions = scenario.assertions.map((a) =>
    evaluateObservedCount({ marker: a.marker, expected: a.expected, observed: markers[a.marker] ?? 0 }));
  return { name: scenario.name, log, markers, assertions,
    passed: assertions.every((a) => a.passed), semantics: "observed-count" };
}

// Run the whole agent-callback pack (or any scenario list) in one call:
// fresh sample handler per scenario, observed-count verdicts, exit code
// for CI. This is what `eventmere pack` and the hosted sandbox report.
// Failure paths are results, not crashes: a malformed or duplicate-named
// scenario fails in place while the rest still run, and an empty pack
// never reports a false green.
export function runPack(pack = agentCallbackPack) {
  if (!Array.isArray(pack) || pack.length === 0) {
    return { results: [], passed: false, exitCode: 1,
      summary: "0/0 scenarios passed", error: "pack must contain at least one scenario",
      semantics: "observed-count" };
  }
  const seen = new Set();
  const results = pack.map((scenario, index) => {
    const name = typeof scenario?.name === "string" && scenario.name
      ? scenario.name : `scenario ${index + 1}`;
    try {
      if (seen.has(name)) throw new Error(`duplicate scenario name: ${name}`);
      seen.add(name);
      return runSimulation(scenario);
    } catch (error) {
      return { name, log: [], markers: {}, assertions: [], passed: false,
        error: error instanceof Error ? error.message : String(error),
        semantics: "observed-count" };
    }
  });
  const passed = results.every((r) => r.passed);
  return { results, passed, exitCode: passed ? 0 : 1,
    summary: `${results.filter((r) => r.passed).length}/${results.length} scenarios passed`,
    semantics: "observed-count" };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Local/CI runner: delivers steps to the user's own endpoint (localhost is
// allowed here — this runs in the user's environment, unlike server
// delivery), then polls the probe contract until assertions pass or timeout.
export async function runScenarioAgainstTarget(scenario, { targetUrl, probeUrl, fetchImpl = fetch, sleepImpl = sleep, secret } = {}) {
  validateScenario(scenario);
  if (!targetUrl || !probeUrl) throw new Error("targetUrl and probeUrl are required");
  const probe = resolveProbeOptions(scenario.probe);
  try {
    for (const step of scenario.steps) {
      await fetchImpl(targetUrl, { method: "POST",
        headers: { "content-type": "application/json", ...(secret ? { authorization: `Bearer ${secret}` } : {}) },
        body: JSON.stringify({ type: step.event, step }) });
    }
    const deadline = Date.now() + probe.timeoutMs;
    let assertions = [];
    for (;;) {
      const res = await fetchImpl(probeUrl);
      const markers = readProbeMarkers(await res.json());
      assertions = scenario.assertions.map((a) =>
        evaluateObservedCount({ marker: a.marker, expected: a.expected, observed: markers[a.marker] ?? 0 }));
      if (assertions.every((a) => a.passed) || Date.now() >= deadline) break;
      await sleepImpl(probe.pollIntervalMs);
    }
    const passed = assertions.every((a) => a.passed);
    return { name: scenario.name, assertions, passed,
      ...(passed ? {} : { error: `probe assertions not met within ${probe.timeoutMs}ms` }),
      exitCode: passed ? 0 : 1, semantics: "observed-count" };
  } catch (error) {
    // Unreachable target or malformed probe payload is a failed run with
    // a CI exit code and JUnit detail, never an unhandled crash.
    return { name: scenario.name, assertions: [], passed: false,
      error: error instanceof Error ? error.message : String(error),
      exitCode: 1, semantics: "observed-count" };
  }
}

const xmlEscape = (s) => String(s).replace(/[<>&"']/g, (c) =>
  ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));

export function toJUnitXml(results) {
  const failures = results.filter((r) => !r.passed).length;
  const cases = results.map((r) => {
    const detail = r.error ?? r.assertions.map((a) => `${a.marker}: expected ${a.expected}, observed ${a.observed}`).join("; ");
    return r.passed
      ? `  <testcase classname="eventmere.scenario" name="${xmlEscape(r.name)}"/>`
      : `  <testcase classname="eventmere.scenario" name="${xmlEscape(r.name)}"><failure message="${xmlEscape(detail)}"/></testcase>`;
  }).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="eventmere" tests="${results.length}" failures="${failures}">\n${cases}\n</testsuite>\n`;
}
