export type DeliveryState =
  | "pending"
  | "claimed"
  | "delivering"
  | "succeeded"
  | "retry_scheduled"
  | "dead_lettered"
  | "disabled_destination";

export interface ObservedCountAssertion {
  marker: string;
  expected: number;
}

export interface ScenarioStep {
  type: "deliver" | "duplicate" | "delay" | "replay";
  event: string;
  delayMs?: number;
}

export interface ProbeOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
}

export interface Scenario {
  version: 1;
  name: string;
  steps: ScenarioStep[];
  assertions: ObservedCountAssertion[];
  probe?: ProbeOptions;
}

export declare const deliveryStates: readonly DeliveryState[];
export declare function canTransition(from: DeliveryState, to: DeliveryState): boolean;
export declare function assertTransition(from: DeliveryState, to: DeliveryState): DeliveryState;
export declare function deliveryOutcome(status: number): DeliveryState;
export declare function retryDelayMs(attempt: number, random?: () => number): number;
export declare function evaluateObservedCount(input: {
  marker: string;
  expected: number;
  observed: number;
}): { marker: string; expected: number; observed: number; passed: boolean; semantics: "observed-count" };
export declare function readProbeMarkers(payload: unknown): Record<string, number>;
export declare function validateScenario(scenario: Scenario): Scenario;
export declare const probeDefaults: Readonly<{ pollIntervalMs: 500; timeoutMs: 10000 }>;
export declare function resolveProbeOptions(probe?: ProbeOptions): { pollIntervalMs: number; timeoutMs: number };
