/**
 * WHAT: adding this phone, signing in with it and removing it: the page between the phone (lib/phone-key.ts) and the server (services/device-keys-api.ts).
 * WHO uses it: the sign-in page (lib/use-sign-in.ts) and the profile (components/auth/DeviceKeysPanel.tsx).
 */
import { DEVICE_KEY_CODES, DEVICE_KEY_LIMITS } from "@timesheet/shared";
import { deviceKeysApi } from "../services/device-keys-api";
import { currentAccessToken } from "../services/api";
import { hasPhoneKeys, phoneKey, PHONE_ACCOUNTS_MOST, PhoneKeyError, type PhoneKeyEntry, type PhoneKeyProblem, type PhoneKeyState } from "./phone-key";
import { isApple } from "./phone-look";
import { runInBackground } from "./run-in-background";

/** What the phone's own question is called on this phone. */
export const fingerOrFace = (): string => (isApple() ? "Face ID or Touch ID" : "fingerprint or face");
export const PHONE_KEY_QUERY = ["phone-key"] as const;
export const DEVICE_KEYS_QUERY = ["auth", "device-keys"] as const;

const IN_THE_PHONE: Record<PhoneKeyProblem, string | null> = {
  // The person closed the question: nothing to tell them.
  cancelled: null,
  wait: "You closed the question twice. Wait half a minute, or use your password.",
  locked: "Too many tries. Lock your phone, unlock it with its code, then try again.",
  gone: "The fingerprints or faces on this phone have changed. Sign in with your password, then switch this on again in your profile.",
  busy: "Your phone is still asking. Answer that question first.",
  full: "This phone already has five accounts. Remove one on the sign-in page first.",
  failed: "Your phone could not check it. Try again, or use your password.",
  unknown: "This version of the app can't do that. Update the app, or use your password."
};

const refusal = (error: unknown) => (error as { response?: { data?: { code?: string; message?: string } } })?.response?.data;

/** Words for a person, or null when there is nothing to say. */
export function deviceKeyProblem(error: unknown): string | null {
  if (error instanceof PhoneKeyError) return error.why in IN_THE_PHONE ? IN_THE_PHONE[error.why] : IN_THE_PHONE.failed;
  const said = refusal(error);
  if (said?.code === DEVICE_KEY_CODES.REFUSED) return "This phone can't sign you in any more. Use your password, then switch it on again in your profile.";
  return said?.message ?? "TimeSphere could not be reached. Check your connection and try again.";
}

export const needsCodeNow = (error: unknown): boolean => refusal(error)?.code === DEVICE_KEY_CODES.CODE_NEEDED;

/** The phone's name for itself, as the server takes it. */
const nameOf = (device: string) => device.replace(/\p{C}/gu, "").trim().slice(0, DEVICE_KEY_LIMITS.nameMax) || "Phone";

/** The account as the sign-in page shows it. */
export interface KeyOwner {
  id: string;
  name: string;
  email: string;
}
const shown = ({ id, name, email }: KeyOwner) => ({ name, detail: email, person: id });

export async function addThisPhone({ password, code, person, token }: { password: string; code?: string; person: KeyOwner; token?: string }): Promise<void> {
  const { keyId, workspaceId, challenge } = await deviceKeysApi.addOptions(password, code, token);
  const made = await phoneKey.add({ keyId, workspaceId, challenge, ...shown(person) });
  await deviceKeysApi.add({ keyId, challenge, kind: isApple() ? "APP_IOS" : "APP_ANDROID", publicKey: made.publicKey, signature: made.signature, name: nameOf(made.device) }, token);
  await phoneKey.keep(keyId);
}

/** A key from before the phone kept more than a name. */
function complete({ keyId, person }: PhoneKeyEntry, user: KeyOwner) {
  if (!person) runInBackground(phoneKey.describe({ keyId, detail: user.email, person: user.id }).catch(() => undefined));
}

/** Is there room on this phone for this person? Their own key from before makes room for the new one. */
export const hasRoom = (here: PhoneKeyState, person: string): boolean => here.keys.filter((key) => key.person !== person).length < (here.many ? PHONE_ACCOUNTS_MOST : 1);

export async function signInWithPhone(key: PhoneKeyEntry, rememberMe: boolean) {
  const { keyId } = key;
  try {
    const { challenge } = await deviceKeysApi.signInOptions(keyId);
    const session = await deviceKeysApi.signIn({ keyId, challenge, signature: await phoneKey.sign(keyId, challenge), rememberMe });
    complete(key, session.user);
    return session;
  } catch (error) {
    // The server will not take this key again: the button would only disappoint.
    if (refusal(error)?.code === DEVICE_KEY_CODES.REFUSED) await phoneKey.forget(keyId);
    throw error;
  }
}

export async function removePhone(id: string): Promise<void> {
  await deviceKeysApi.remove(id);
  const here = await phoneKey.state();
  if (here.keys.some((key) => key.keyId === id)) await phoneKey.forget(id);
}

const DECLINED = "timesheet:phone-key-declined";
/** "Not now" is kept for each person: somebody else on this phone is asked again. */
const declined = () => (localStorage.getItem(DECLINED) ?? "").split(",").filter(Boolean);
export const declineOffer = (person: string) => localStorage.setItem(DECLINED, [person, ...declined().filter((one) => one !== person)].slice(0, 20).join(","));

/** May this phone be offered to somebody who just signed in with a password? Anything unclear means no: the profile has it too. */
export async function mayOffer(person: string, token: string): Promise<boolean> {
  // Somebody else is still signed in here ("switch account"): every request would go in their name.
  if (!hasPhoneKeys() || currentAccessToken() || declined().includes(person)) return false;
  try {
    const here = await phoneKey.state();
    if (here.available !== "yes" || !hasRoom(here, person)) return false;
    const { keys, cantAdd, needsCode } = await deviceKeysApi.list(token);
    // The code of the second step was just used up; asking for another one here is no help.
    return !cantAdd && !needsCode && !keys.some((key) => key.works && here.keys.some((one) => one.keyId === key.id));
  } catch {
    return false;
  }
}
