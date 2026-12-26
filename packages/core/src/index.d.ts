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

export type SignaturePreset = "standard-webhooks" | "stripe" | "github";

export interface SignatureVerdict {
  preset: SignaturePreset | string | null;
  ok: boolean;
  code: string;
  explanation: string;
  eventId?: string | null;
  timestampSeconds?: number;
  skewSeconds?: number;
}

export interface StoredEvent {
  id: string;
  sourceId: string;
  preset: SignaturePreset;
  dedupeKey: string;
  rawBody: Uint8Array;
  payloadBytes: number;
  receivedAt: string;
}

export interface EventStore {
  insertOnce(event: StoredEvent): Promise<{ inserted: boolean; event: StoredEvent }>;
}

export declare const ingestDefaults: Readonly<{
  maxPayloadBytes: 262144;
  timestampToleranceSeconds: 300;
  maxHeaderBytes: 8192;
}>;
export declare const signaturePresets: readonly SignaturePreset[];
export declare function normalizeHeaders(
  headers?: Record<string, string> | Map<string, string>,
): { ok: true; headers: Record<string, string> } | { ok: false; code: string; header: string };
export declare function verifySignature(input: {
  preset: SignaturePreset;
  headers: Record<string, string> | Map<string, string>;
  rawBody: string | Uint8Array | ArrayBuffer;
  secret: string | string[];
  nowSeconds?: number;
  toleranceSeconds?: number;
}): Promise<SignatureVerdict>;
export declare function createMemoryEventStore(): EventStore & {
  list(): Promise<StoredEvent[]>;
  readonly size: number;
};
export declare function ingestEvent(input: {
  sourceId: string;
  preset: SignaturePreset;
  secret: string;
  headers: Record<string, string> | Map<string, string>;
  rawBody: string | Uint8Array | ArrayBuffer;
  store: EventStore;
  nowSeconds?: number;
  toleranceSeconds?: number;
  maxPayloadBytes?: number;
  receivedAt?: string;
}): Promise<{
  status: number;
  accepted: boolean;
  duplicate: boolean;
  event?: StoredEvent;
  verdict: SignatureVerdict;
}>;
