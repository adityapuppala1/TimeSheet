/**
 * WHAT: asks the phone app for its sign-in key: a key in the phone's secure hardware that signs once after a finger or a face was checked.
 * The two apps answer the same questions: mobile/android PhoneKey.java, mobile/ios PhoneKey.swift. In a browser there is none of this, and every
 * function here says so. The app decides what is signed; this file only carries messages.
 */

export interface PhoneKeyEntry {
  keyId: string;
  workspaceId: string;
  /** Whose key it is, for the sign-in page: nobody is signed in there. */
  name: string;
  /** Tells this account from another: the email. An app from before 2027 keeps neither this nor `person`, the id of the account. */
  detail?: string;
  person?: string;
}
export interface PhoneKeyState {
  /** `none-enrolled`: the phone could, but has no finger or face set up. */
  available: "yes" | "none-enrolled" | "no";
  /** One for each person who switched it on here, the last one used first. */
  keys: PhoneKeyEntry[];
  /** false: an app from before 2027, where a second person's key takes the place of the first. */
  many: boolean;
}
/** So many people of one workspace fit on a phone (PhoneKey.java, PhoneKey.swift). */
export const PHONE_ACCOUNTS_MOST = 5;
/** `gone`: the phone has no such key any more, for example because another finger was added. `wait`: the person closed the question more than once just now. */
export type PhoneKeyProblem = "cancelled" | "wait" | "locked" | "gone" | "busy" | "full" | "failed" | "unknown";

export class PhoneKeyError extends Error {
  constructor(readonly why: PhoneKeyProblem) {
    super(`phone key: ${why}`);
  }
}

type Answer = Record<string, unknown> & { ok: boolean; why?: PhoneKeyProblem };
interface AndroidBridge {
  postMessage: (text: string) => void;
  onmessage: ((event: { data: string }) => void) | null;
}
interface PhoneWindow {
  TimeSphereKey?: AndroidBridge;
  webkit?: { messageHandlers?: { timesphereKey?: { postMessage: (message: object) => Promise<Answer> } } };
}

const phone = () => window as unknown as PhoneWindow;
/** The app of this version, or a newer one. An older app says nothing, and a question to it would wait for ever. */
export const hasPhoneKeys = (): boolean => Boolean(phone().TimeSphereKey ?? phone().webkit?.messageHandlers?.timesphereKey);

let last = 0;
const waiting = new Map<number, (answer: Answer) => void>();

function askAndroid(bridge: AndroidBridge, message: object): Promise<Answer> {
  bridge.onmessage = (event) => {
    const answer = JSON.parse(event.data) as Answer & { id: number };
    waiting.get(answer.id)?.(answer);
    waiting.delete(answer.id);
  };
  last += 1;
  const id = last;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    bridge.postMessage(JSON.stringify({ ...message, id }));
  });
}

async function ask<T>(message: { kind: string; [part: string]: string }): Promise<T> {
  const { TimeSphereKey: android, webkit } = phone();
  const iphone = webkit?.messageHandlers?.timesphereKey;
  if (!android && !iphone) throw new PhoneKeyError("unknown");
  const answer = await (android ? askAndroid(android, message) : iphone!.postMessage(message));
  if (!answer.ok) throw new PhoneKeyError(answer.why ?? "failed");
  return answer as T;
}

export const phoneKey = {
  state: async (): Promise<PhoneKeyState> => {
    if (!hasPhoneKeys()) return { available: "no", keys: [], many: false };
    const { available, keys, key } = await ask<Pick<PhoneKeyState, "available"> & { keys?: PhoneKeyEntry[]; key: PhoneKeyEntry | null }>({ kind: "state" });
    return { available, keys: keys ?? (key ? [key] : []), many: keys !== undefined };
  },
  /** Makes a key and signs the server's question with it. It counts only after `keep`. */
  add: (entry: PhoneKeyEntry & { challenge: string }) => ask<{ publicKey: string; signature: string; device: string }>({ kind: "add", ...entry }),
  /** The server took it. */
  keep: (keyId: string) => ask<object>({ kind: "keep", keyId }),
  sign: async (keyId: string, challenge: string) => (await ask<{ signature: string }>({ kind: "sign", keyId, challenge })).signature,
  /** For a key from an older app, right after it signed: the app takes what is missing and changes nothing else. */
  describe: (entry: Required<Pick<PhoneKeyEntry, "keyId" | "detail" | "person">>) => ask<object>({ kind: "describe", ...entry }),
  forget: (keyId: string) => ask<object>({ kind: "forget", keyId })
};
