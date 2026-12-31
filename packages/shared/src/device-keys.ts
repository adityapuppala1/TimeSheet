/**
 * "Sign in with fingerprint or face": a key that a phone keeps in its secure hardware, and whose public half the server knows. What the app, the page and the server agree on.
 *
 * WHAT THE SERVER CAN'T SEE. A right signature proves that the phone with this key answered this question, and nothing else. That a finger or a face opened the key is what the app
 * asked of the phone when it made the key. The server takes the app's word for it.
 * The page can't tell either, but it can make the phone ask: script that got into a page could put up the question at a moment when the person expects one. The question names the workspace
 * and says "sign in", the answer is good for that one question, and after two that were closed the apps ask no other to sign in for half a minute.
 */
import { z } from "zod";

/** A key made by a browser (a passkey) would be another kind. */
export const DEVICE_KEY_KINDS = ["APP_ANDROID", "APP_IOS"] as const;
export type DeviceKeyKind = (typeof DEVICE_KEY_KINDS)[number];

export const DEVICE_KEY_LIMITS = {
  /** For each person. */
  most: 5,
  nameMax: 60,
  /** How long a question can be answered. */
  answerWithinSeconds: 120
} as const;

/** Why a request was refused, as `code` of the answer. */
export const DEVICE_KEY_CODES = {
  /** A super admin switched it off for the workspace. */
  OFF: "DEVICE_KEYS_OFF",
  /** The workspace takes no passwords for signing in. */
  SSO_ONLY: "DEVICE_KEYS_SSO_ONLY",
  /** This person came in through single sign-on or the directory. */
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- a code, not a secret
  NOT_PASSWORD: "DEVICE_KEYS_NOT_PASSWORD",
  /** A session from before it was written down how people came in. */
  SIGN_IN_AGAIN: "DEVICE_KEYS_SIGN_IN_AGAIN",
  FULL: "DEVICE_KEYS_FULL",
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- a code, not a secret
  PASSWORD_WRONG: "DEVICE_KEY_PASSWORD_WRONG",
  CODE_NEEDED: "DEVICE_KEY_CODE_NEEDED",
  CODE_WRONG: "DEVICE_KEY_CODE_WRONG",
  /** The question was answered before, is too old, or was never asked. Ask for a new one. */
  EXPIRED: "DEVICE_KEY_CHALLENGE_EXPIRED",
  /** Not a P-256 key. */
  KEY_INVALID: "DEVICE_KEY_INVALID",
  /** Adding: the signature doesn't fit the key that came with it. */
  SIGNATURE_WRONG: "DEVICE_KEY_SIGNATURE_WRONG",
  KNOWN: "DEVICE_KEY_KNOWN",
  /** Signing in: this key opens nothing. Why is never said. */
  REFUSED: "DEVICE_KEY_REFUSED",
  ORIGIN: "DEVICE_KEY_ORIGIN",
  NOT_FOUND: "DEVICE_KEY_NOT_FOUND"
} as const;

export type DeviceKeyPurpose = "add" | "sign-in";
export interface DeviceKeyMessage {
  purpose: DeviceKeyPurpose;
  /** scheme://host[:port] in lower case, without a default port and without a slash at the end. The app takes it from its own list, never from the page. */
  origin: string;
  workspaceId: string;
  keyId: string;
  challenge: string;
}
/**
 * What the phone signs (ECDSA with SHA-256), as UTF-8: six lines joined with "\n", and nothing after the last one. The order is fixed and no part may hold a line break or
 * be empty, so no two messages read the same.
 */
export function deviceKeyMessage({ purpose, origin, workspaceId, keyId, challenge }: DeviceKeyMessage): string {
  const parts = ["timesphere-device-key-v1", purpose, origin, workspaceId, keyId, challenge];
  if (parts.some((part) => part === "" || /[\r\n]/.test(part))) throw new Error("A part of the message is empty or holds a line break.");
  return parts.join("\n");
}

const keyId = z.uuid().toLowerCase();
/** 32 random bytes. */
const challenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const base64 = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/);

export const deviceKeyAddOptionsSchema = z.strictObject({ password: z.string().min(1).max(500), code: z.string().trim().min(6).max(20).optional() });
export const deviceKeyAddSchema = z.strictObject({
  keyId,
  challenge,
  kind: z.enum(DEVICE_KEY_KINDS),
  /** The X.509 SubjectPublicKeyInfo of the key. */
  publicKey: base64(400),
  signature: base64(200),
  /** No control characters. */
  name: z.string().trim().min(1).max(DEVICE_KEY_LIMITS.nameMax).regex(/^\P{C}+$/u)
});
export const deviceKeySignInOptionsSchema = z.strictObject({ keyId });
export const deviceKeySignInSchema = z.strictObject({ keyId, challenge, signature: base64(200), rememberMe: z.boolean().optional() });
export const deviceKeySettingsSchema = z.strictObject({ enabled: z.boolean() });
export type DeviceKeySettings = z.infer<typeof deviceKeySettingsSchema>;

/** A question to sign. */
export interface DeviceKeyOptions {
  keyId: string;
  workspaceId: string;
  challenge: string;
  expiresInSeconds: number;
}

export interface DeviceKeyView {
  id: string;
  kind: DeviceKeyKind;
  name: string;
  addedAt: string;
  lastUsedAt: string | null;
  /** false: the way this person signs in has changed since, so it opens nothing any more. Remove it, or add the phone again. */
  works: boolean;
}
export interface DeviceKeysView {
  keys: DeviceKeyView[];
  most: number;
  /** null: a phone can be added now. */
  cantAdd: { code: string; message: string } | null;
  /** Adding asks for a code of the second step as well. */
  needsCode: boolean;
}
