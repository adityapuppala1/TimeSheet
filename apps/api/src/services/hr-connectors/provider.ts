/**
 * What a service of another company has to offer to be connected (part F item 7): test the connection, send, say how something stands,
 * and prove that a message came from it. One interface for the three kinds. A provider holds no state here and logs nothing.
 */
import { createHash, createHmac } from "node:crypto";
import type { HrBackgroundCheckType, HrCheckResult, HrServiceErrorCode, HrServiceField, HrServiceKind } from "@timesheet/shared";
import { constantTimeEqual } from "../../utils/security.js";

export type HrServiceSendAction = "PUBLISH" | "UPDATE" | "CLOSE" | "REQUEST" | "SEND" | "CANCEL";

/** Only what the service needs. Read when it is sent, never stored on the way. */
export type HrServicePayload =
  | { kind: "JOB_BOARD"; job: HrPostedJob }
  | { kind: "BACKGROUND_CHECK"; person: { name: string; email: string }; checks: HrBackgroundCheckType[] }
  | { kind: "E_SIGNATURE"; person: { name: string; email: string }; letter: { fileName: string; bytes: Buffer }; lastDay: string }
  | null;
export interface HrPostedJob {
  code: string;
  title: string;
  description: string;
  skills: string[];
  location: string;
  workMode: string;
  employmentType: string;
  experienceMin: number;
  experienceMax: number | null;
  lastDay: string | null;
  url: string | null;
}

export interface HrServiceCall {
  action: HrServiceSendAction;
  /** The same for every try: a service that knows it does the work once. */
  onceKey: string;
  /** Of an earlier answer; null the first time. */
  externalId: string | null;
  /**
   * Of a CLOSE or CANCEL without an externalId: the key the item was sent under, the same each time. EVERYTHING the service got under it
   * goes, also when it got it twice or took one of them back already. Nothing there under that key is a success.
   */
  sentKey?: string;
  payload: HrServicePayload;
}
export interface HrServiceReceipt {
  externalId: string;
  url?: string;
}
export interface HrIncomingApplication {
  /** The board's own id of the application, the same each time. */
  id: string;
  name: string;
  email: string;
  phone?: string;
  currentTitle?: string;
  currentCompany?: string;
  location?: string;
  resume?: { bytes: Buffer; fileName: string };
}
export interface HrServiceState {
  status: "OPEN" | "DONE" | "DECLINED";
  url?: string;
  result?: HrCheckResult;
  file?: { bytes: Buffer; fileName: string };
  /** Everybody so far, each time: whoever was taken in is skipped, and whoever was held back is found again. */
  applications?: HrIncomingApplication[];
}
export interface HrServiceMessage {
  headers: Record<string, string | string[] | undefined>;
  raw: Buffer;
  secret: string;
  now: Date;
}
export type HrServiceValues = Record<string, string>;

export interface HrServiceProvider {
  id: string;
  kind: HrServiceKind;
  name: string;
  /** No real service: offered only where the server says so. */
  test: boolean;
  fields: HrServiceField[];
  /** It recognises `onceKey`, so a try whose answer got lost may be made again. Otherwise a person decides. */
  repeatSafe: boolean;
  /** It can take back what it got under a key (`sentKey`) although it never told us its own id. Otherwise a person looks for it there. */
  cancelsByKey: boolean;
  check: (values: HrServiceValues) => Promise<void>;
  send: (values: HrServiceValues, call: HrServiceCall) => Promise<HrServiceReceipt>;
  state: (values: HrServiceValues, externalId: string) => Promise<HrServiceState>;
  /** null: not from the service, too old, or not readable. */
  verify: (message: HrServiceMessage) => { deliveryId: string; externalId: string } | null;
}

/** Why a call did not work. `sent`: whether the service may have it. `again`: trying later can help. */
export class HrServiceFailure extends Error {
  constructor(
    public readonly code: HrServiceErrorCode,
    public readonly sent: "NO" | "MAYBE",
    public readonly again: boolean
  ) {
    super(code);
  }
}

export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/* ---------- Signed messages ---------- */

/** A message older or newer than this is refused, so a caught one cannot be sent again later. Within it, its id is taken once. */
export const HR_SERVICE_MESSAGE_WINDOW_MS = 5 * 60_000;
const DELIVERY_ID = /^[\w.:-]{8,120}$/;
const EXTERNAL_ID = /^[\w.:-]{1,191}$/;
export const isHrExternalId = (value: unknown): value is string => typeof value === "string" && EXTERNAL_ID.test(value);
const LINK_MAX = 1000;
/** What a service gives as a link, or null when it is not a plain web address. Never cut: half an address leads somewhere else. */
export function hrServiceLink(value: unknown): string | null {
  if (typeof value !== "string" || value.length > LINK_MAX || !URL.canParse(value)) return null;
  const { protocol, username, password } = new URL(value);
  return (protocol === "https:" || protocol === "http:") && username === "" && password === "" ? value : null;
}
const one = (value: string | string[] | undefined): string => (typeof value === "string" ? value : "");

/** HMAC-SHA256 over the time, the id and the bytes as they arrived. */
export const signHrServiceMessage = (secret: string, timestamp: string, deliveryId: string, raw: Buffer): string => createHmac("sha256", secret).update(`${timestamp}.${deliveryId}.`).update(raw).digest("hex");

/** The scheme for a service that has none of its own: X-Service-Timestamp (seconds), X-Service-Id, X-Service-Signature "v1=<hex>". */
export function verifyHrServiceMessage({ headers, raw, secret, now }: HrServiceMessage): { deliveryId: string; externalId: string } | null {
  const [timestamp, deliveryId, signature] = [one(headers["x-service-timestamp"]), one(headers["x-service-id"]), one(headers["x-service-signature"])];
  if (!/^\d{9,11}$/.test(timestamp) || !DELIVERY_ID.test(deliveryId)) return null;
  if (!constantTimeEqual(signature, `v1=${signHrServiceMessage(secret, timestamp, deliveryId, raw)}`)) return null;
  if (Math.abs(now.getTime() - Number(timestamp) * 1000) > HR_SERVICE_MESSAGE_WINDOW_MS) return null;
  try {
    const { externalId } = JSON.parse(raw.toString("utf8")) as { externalId?: unknown };
    return isHrExternalId(externalId) ? { deliveryId, externalId } : null;
  } catch {
    return null;
  }
}
