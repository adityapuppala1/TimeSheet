/**
 * How a push leaves this server. One channel for each kind of device: WEB is the only one now, and a store app adds its own here without a change to
 * who gets what (who.ts, outbox.ts).
 */
export interface PushToSend {
  /** The device's address, opened (devices.ts, openAddress). */
  address: unknown;
  payload: Buffer;
  topic: string;
  /** How long the service keeps it for a device that is off. */
  ttlSeconds: number;
  urgent: boolean;
}
/** GONE: the device will never answer again. LATER: try once more; `down`: the service itself is the reason, not this one push. FAILED: this one can't be sent. */
export type PushOutcome = { result: "SENT" | "GONE" | "FAILED" } | { result: "LATER"; afterMs: number; down: boolean };
export interface PushChannel {
  /** The name of the service this address belongs to. Each service has a line of its own (lanes.ts). */
  serviceOf: (address: unknown) => string;
  send: (push: PushToSend) => Promise<PushOutcome>;
}
