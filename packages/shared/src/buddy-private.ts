/**
 * WHAT: the contract of Private chat (docs/superpowers/plans/2026-12-29-buddy-chat-private.md; server: services/buddy/private/, routes under
 * /api/buddy/private). Two colleagues write to each other, and the server stores and passes on only text it can't open.
 *
 * A TRIAL UNTIL AN OUTSIDE TEAM HAS REVIEWED IT. BUDDY_PRIVATE_REVIEW below is empty until then, and while it is, no setting, plan, exception or
 * role opens it: only the server's own variable BUDDY_PRIVATE_TRIAL does, for one workspace, never on a live server (services/buddy/private/mode.ts).
 *
 * WHAT IS CHECKED HERE is the form of every request, strictly: a field nobody knows is refused. Whether a signature is right, whose device it is and
 * who may be written to are the server's and the browser's own checks.
 *
 * WHAT IS SEALED for a device is not here: buddy-private-envelope.ts. The server never sees it, but for a message that somebody reports.
 *
 * NAMES LIKE `device_keys` are the library's (@matrix-org/matrix-sdk-crypto-wasm). Its requests go out as it made them, so that nothing is lost by
 * writing them again. apps/api/tests/unit/buddy-private-contract.test.ts holds real ones against these schemas.
 */
import { z } from "zod";
import { BUDDY_PRIVATE_ENVELOPE, buddyPrivateCopySchema, type BuddyPrivateCopy } from "./buddy-private-envelope.js";
import type { BuddyPersonView, BuddySendBlock } from "./buddy-messages.js";
import { BUDDY_REPORT_LIMITS, buddyReportReasons } from "./buddy-reports.js";

/* ---------- May it run ---------- */

/** The outside review. ONLY A RELEASE of the product fills it, after the owner's written yes and together with docs/BUDDY_PRIVATE_REVIEW.md. */
export interface BuddyPrivateReview {
  /** The team that reviewed it. */
  by: string;
  /** YYYY-MM-DD */
  date: string;
  /** What they reviewed. */
  commit: string;
  /** Of the library. Another major version needs another review. */
  libraryMajor: number;
}
export const BUDDY_PRIVATE_REVIEW: Readonly<BuddyPrivateReview> | null = null;

export const BUDDY_PRIVATE_LIBRARY = { name: "@matrix-org/matrix-sdk-crypto-wasm", version: "19.3.1" } as const;

export const buddyPrivateModes = ["OFF", "TRIAL", "STOPPED", "ON"] as const;
/** OFF: every route answers 404. TRIAL: works, with the trial line on every screen. STOPPED: what is on a device can be read, nothing is sent. ON: works. */
export type BuddyPrivateMode = (typeof buddyPrivateModes)[number];
export const buddyPrivateStops = ["SETTING", "PLAN", "TRIAL_ENDED", "TRIAL_FULL", "PULLED_BACK"] as const;
/** Why it is STOPPED. SETTING: Buddy Chat or Private chat was switched off. TRIAL_ENDED: also when the server has no trial for this workspace any more. */
export type BuddyPrivateStop = (typeof buddyPrivateStops)[number];

export const BUDDY_PRIVATE_TRIAL_LIMITS = { daysAhead: 90, peopleMax: 25 } as const;

/* ---------- Limits ---------- */

export const BUDDY_PRIVATE_LIMITS = {
  /** Active devices of one person, and those that wait to join. */
  devicesMax: 3,
  waitingMax: 1,
  waitingHours: 24,
  /** Not opened for this long: warned from the first, removed at night after the second. */
  closedWarnDays: 60,
  closedDays: 90,
  deviceNameMax: 60,
  /** Setting up, asking to join and starting again, together. */
  startsPerDay: 5,
  /** Passwords and codes that are looked at for it, right or wrong, over all copies of the server. The lock of the sign-in page comes sooner on one copy. */
  proofsPerHour: 10,
  /** An account without a password and a second factor must have signed in this recently. */
  freshSignInMinutes: 10,
  oneTimeKeysMax: 50,
  /** People the library may name in one request. It asks about everybody it knows and lost sight of at once, up to 250, and offers a request that was
   *  refused again and again: so somebody who can't be written to is left out of the answer, and never a reason to refuse all of it. */
  libraryPeopleMax: 250,
  claimsPerHour: 60,
  claimsPerDevicePerHour: 10,
  /** One sealed copy, as JSON, in bytes. */
  /** Above the longest text that can be sealed, with the names around it. */
  copyMaxBytes: BUDDY_PRIVATE_ENVELOPE.copyBodyMax + 1024,
  /** Everybody's devices except the one that sends: 3 + 3 - 1. */
  copiesMax: 5,
  /** The body of any request. */
  bodyMaxBytes: 1024 * 1024,
  /** For one device, from all chats together, and from one chat: nobody can use up the whole device alone. */
  waitingCopiesMax: 1000,
  waitingCopiesPerChat: 300,
  waitingCopiesDays: 30,
  inboxPage: 100,
  inboxPerMinute: 60,
  /** Of a removed message its id is kept this long, so that every device learns of it. */
  removedDays: 90,
  removedPage: 500,
  peoplePage: 50,
  eventsPage: 50,
  /** The exact text of a message, as it comes with a report. */
  reportedBodyMax: 65_536,
  reportEarlier: BUDDY_REPORT_LIMITS.earlier
} as const;

/** Codes of refusals. Every other refusal is the 404 of `NOT_FOUND`, which says nothing about why. */
export const BUDDY_PRIVATE_CODES = {
  /** 404. Private chat is off for you, or there is no such chat, person or device for you: the same answer. */
  NOT_FOUND: "BUDDY_PRIVATE_NOT_FOUND",
  /** 409. Reading goes on; `details.reason` is a BuddyPrivateStop. */
  STOPPED: "BUDDY_PRIVATE_STOPPED",
  /** 409. This browser is not one of your devices. */
  NO_DEVICE: "BUDDY_PRIVATE_NO_DEVICE",
  /** 409. This device waits and hasn't been approved. */
  WAITING: "BUDDY_PRIVATE_WAITING",
  /** 403. Signed in without "Remember me", or in another browser than the device was set up in. */
  NOT_HERE: "BUDDY_PRIVATE_NOT_HERE",
  /** 403. The password or the code was wrong or is missing; `details.needs` is a BuddyPrivateAgain. */
  SIGN_IN_AGAIN: "BUDDY_PRIVATE_SIGN_IN_AGAIN",
  /** 409. Three devices, or one that waits already. */
  TOO_MANY_DEVICES: "BUDDY_PRIVATE_TOO_MANY_DEVICES",
  /** 409. There is another identity already, or this is not the main device, or the keys are not those of this device. */
  KEYS: "BUDDY_PRIVATE_KEYS",
  /** 409. The devices named are not the ones there are now; `details` is a BuddyPrivateDevicesChanged. */
  DEVICES: "BUDDY_PRIVATE_DEVICES",
  /** 403. `details.block` is a BuddySendBlock. */
  BLOCKED: "BUDDY_PRIVATE_BLOCKED",
  /** 422. The text and its opening don't fit what the server got when the message was sent. */
  PROOF: "BUDDY_PRIVATE_PROOF"
} as const;

/* ---------- Names the library uses ---------- */

const uuid = (what: string) => z.uuid(`This is not a valid ${what}.`);
const deviceId = uuid("device");
const messageId = uuid("message");
const userId = z.string().regex(/^[\w-]{1,64}$/, "This is not a valid person.");
/** Numbers of the database that can grow beyond what a JSON number holds. */
const bigId = z.string().regex(/^[1-9]\d{0,18}$/, "This is not a valid number.");
/** 32 bytes, and a signature of 64, in base64 without "=". The last sign can hold bits that belong to no byte: they must be 0, so that there is one text for each value.
 *  Another spelling of the same bytes would pass as another key here, and the library refuses it. */
const key32 = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/, "This is not a valid key.");
const signature = z.string().regex(/^[A-Za-z0-9+/]{85}[AQgw]$/, "This is not a valid signature.");
/** The points of small order of Ed25519 and Curve25519, in every spelling: with the first anybody can sign, with the second every agreed key is the same known one. No
 *  real key is one of them, so one list does for both. */
const WEAK_KEYS: ReadonlySet<string> = new Set([
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIA",
  "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  "AQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIA",
  "JuiVj8KyJ7BFw/SJ8u+Y8NXfrAXTxjM5sTgCiG1T/AU",
  "JuiVj8KyJ7BFw/SJ8u+Y8NXfrAXTxjM5sTgCiG1T/IU",
  "xxdqcD1N2E+6PAt2DRBnDyogU/osOczGTsf9d5KsA3o",
  "xxdqcD1N2E+6PAt2DRBnDyogU/osOczGTsf9d5KsA/o",
  "7P///////////////////////////////////////38",
  "7P////////////////////////////////////////8",
  "7f///////////////////////////////////////38",
  "7f////////////////////////////////////////8",
  "7v///////////////////////////////////////38",
  "7v////////////////////////////////////////8",
  "4Ot6fDtBuK4WVuP68Z/EatoJjeucMrH9hmIFFl9JuAA",
  "4Ot6fDtBuK4WVuP68Z/EatoJjeucMrH9hmIFFl9JuIA",
  "X5yVvKNQjCSx0LFVnIPvWwREXMRYHI6G2CJO3dCfEVc",
  "X5yVvKNQjCSx0LFVnIPvWwREXMRYHI6G2CJO3dCfEdc"
]);
const publicKey = key32.refine((key) => !WEAK_KEYS.has(key), "This is not a valid key.");
const LIBRARY_USER = /^@([\w-]{1,64}):([\w-]{1,64})$/;
const libraryUser = z.string().regex(LIBRARY_USER, "This is not a valid person.");

/** A person as the library names them: "@<id of the person>:<id of the workspace>". */
export const buddyLibraryUser = (person: string, workspaceId: string): string => `@${person}:${workspaceId}`;
/** The person behind such a name, or null when it is not one of this workspace. */
export function personOfLibraryUser(name: string, workspaceId: string): string | null {
  const parts = LIBRARY_USER.exec(name);
  return parts && parts[2] === workspaceId ? parts[1] : null;
}

const atMost = (most: number) => (held: Record<string, unknown>) => Object.keys(held).length <= most;
const someOf = (most: number) => (held: Record<string, unknown>) => Object.keys(held).length > 0 && atMost(most)(held);
const exactlyOne = (held: Record<string, unknown>) => Object.keys(held).length === 1;
const signatures = z
  .record(libraryUser, z.record(z.string().regex(/^ed25519:[A-Za-z0-9+/-]{1,64}$/, "This is not a valid key name."), signature).refine(atMost(4), "Too many signatures."))
  .refine(atMost(2), "Too many signatures.");

export const BUDDY_OLM = "m.olm.v1.curve25519-aes-sha2";
const deviceKeyShape = z.strictObject({
  algorithms: z.array(z.enum([BUDDY_OLM, "m.megolm.v1.aes-sha2"])).min(1).max(2),
  device_id: deviceId,
  keys: z.record(z.string().max(60), publicKey).refine(atMost(2), "Too many keys."),
  signatures,
  user_id: libraryUser
});
const bothKeys = (held: z.infer<typeof deviceKeyShape>) => held.algorithms.includes(BUDDY_OLM) && held.keys[`curve25519:${held.device_id}`] !== undefined && held.keys[`ed25519:${held.device_id}`] !== undefined;
/** Both public keys of a device, under its own name and signed by itself. Whether the signature is right is for who reads it. */
export const buddyPrivateDeviceKeysSchema = deviceKeyShape.refine((held) => bothKeys(held) && held.signatures[held.user_id]?.[`ed25519:${held.device_id}`] !== undefined, "These are not the keys of one device, signed by itself.");
export type BuddyPrivateDeviceKeys = z.infer<typeof buddyPrivateDeviceKeysSchema>;

const oneTimeName = z.string().regex(/^signed_curve25519:[A-Za-z0-9+/]{1,40}$/, "This is not a valid key name.");
const oneTimeKey = z.strictObject({ key: publicKey, signatures });
const fallbackKey = z.strictObject({ key: publicKey, fallback: z.literal(true), signatures });
export type BuddyPrivateOneTimeKey = z.infer<typeof oneTimeKey> | z.infer<typeof fallbackKey>;

const crossKey = <U extends string>(usage: U) =>
  z
    .strictObject({ user_id: libraryUser, usage: z.tuple([z.literal(usage)]), keys: z.record(z.string().max(60), publicKey).refine(exactlyOne, "One key is needed."), signatures })
    .refine((held) => Object.entries(held.keys).every(([name, value]) => name === `ed25519:${value}`), "The key has another name.");
const masterKey = crossKey("master");
export type BuddyPrivateMasterKey = z.infer<typeof masterKey>;

/** `{ <person>: { <what was signed>: <it, with the new signature> } }`, for one person and one thing. */
const oneSigned = <T extends z.ZodType>(name: z.ZodType<string, string>, what: T) =>
  z.record(libraryUser, z.record(name, what).refine(exactlyOne, "One signature is needed.")).refine(exactlyOne, "One signature is needed.");
/** The library sends the keys of the device with THE NEW SIGNATURE ONLY, without the one the device made itself. So the server adds this one to what it
 *  holds, and never puts it in place of it. */
const signedDevice = oneSigned(deviceId, deviceKeyShape.refine(bothKeys, "These are not the keys of one device."));
const signedMaster = oneSigned(publicKey, masterKey);

/* ---------- Devices ---------- */

const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
/** How a person shows again that it is them. FRESH: an account without either signed in too long ago, so they sign in again. */
export type BuddyPrivateAgain = "PASSWORD" | "CODE" | "PASSWORD_OR_CODE" | "FRESH";
const again = { password: z.string().min(1).max(200).optional(), code: z.string().trim().min(1).max(40).optional() };
/** POST /devices: set up, or ask to join when there is an identity. POST /start-again: the same, after everything there was is removed in the same
 *  transaction, so the password is asked once. Both answer 201 with a BuddyPrivateNewDevice. */
export const buddyPrivateDeviceSchema = z.strictObject({
  name: z.string().trim().min(1, "Give this device a name.").max(BUDDY_PRIVATE_LIMITS.deviceNameMax, `Use ${BUDDY_PRIVATE_LIMITS.deviceNameMax} characters or fewer.`).refine((name) => !NOT_PLAIN.test(name), "Use letters, numbers and simple signs."),
  ...again
});
export type BuddyPrivateDeviceInput = z.input<typeof buddyPrivateDeviceSchema>;
/** POST /devices/here/share. The device is the one of this browser, never one that is named. */
export const buddyPrivateShareSchema = z.strictObject({});
/** The server's half of the storage key: 32 bytes, base64 without "=". */
export interface BuddyPrivateShare {
  deviceId: string;
  share: string;
}

export const buddyPrivateDeviceStates = ["WAITING", "ACTIVE", "REMOVED"] as const;
export type BuddyPrivateDeviceState = (typeof buddyPrivateDeviceStates)[number];
/** Why a device is gone. */
export const buddyPrivateRemovals = ["PERSON", "REFUSED", "STARTED_AGAIN", "NOT_JOINED", "NOT_OPENED", "RESET", "LEFT", "ERASED"] as const;
export type BuddyPrivateRemoval = (typeof buddyPrivateRemovals)[number];

export interface BuddyPrivateDeviceView {
  id: string;
  name: string;
  state: Exclude<BuddyPrivateDeviceState, "REMOVED">;
  /** The first one: only it can approve another. */
  main: boolean;
  createdAt: string;
  lastSeenAt: string;
}
export interface BuddyPrivateNewDevice extends BuddyPrivateShare {
  /** True: there is an identity already, so this one waits for the main device. False: send the identity (POST /keys/identity). */
  joining: boolean;
}

/** GET /state. While the mode is OFF it is a 404 like everything else. */
export interface BuddyPrivateState {
  mode: Exclude<BuddyPrivateMode, "OFF">;
  /** Only while STOPPED. */
  reason: BuddyPrivateStop | null;
  /** While it is a trial: its last day, YYYY-MM-DD. */
  trial: { until: string; peopleMax: number } | null;
  /** The names for the library: buddyLibraryUser(me.id, me.workspaceId). */
  me: { id: string; workspaceId: string };
  /** The person has the three public keys at the server. */
  hasIdentity: boolean;
  /** 0 before the first set-up. They grow with every change of the identity, and of the devices. */
  identityVersion: number;
  deviceVersion: number;
  /** Your devices, those that wait included, the main one first. */
  devices: BuddyPrivateDeviceView[];
  /** The one of this browser. */
  hereId: string | null;
  /** Signed in with "Remember me". Without it nothing can be set up or opened here. */
  remembered: boolean;
  /** Something waits for the device of this browser. Before anything is opened there: "you have something", never how much. */
  waiting: boolean;
  /** For how many days the workspace keeps messages. Each device deletes its own older ones, also while a legal hold keeps the server's entries: that doesn't reach the text. null: no limit. */
  retentionDays: number | null;
  /** The server's clock, which gave each message its time. By a wrong clock of its own a device would delete everything. */
  now: string;
}

/* ---------- Keys ---------- */

/** POST /keys/upload, from the device of this browser and for it alone. Its device keys can be given once and never changed.
 *  After a lost answer the library sends the same ones again: that is fine, and what the server holds stays, with the signatures added since. */
export const buddyPrivateUploadSchema = z.strictObject({
  device_keys: buddyPrivateDeviceKeysSchema.optional(),
  one_time_keys: z.record(oneTimeName, oneTimeKey).refine(atMost(BUDDY_PRIVATE_LIMITS.oneTimeKeysMax), "Too many keys.").default({}),
  fallback_keys: z.record(oneTimeName, fallbackKey).refine(atMost(1), "Too many keys.").default({})
});
export type BuddyPrivateUpload = z.infer<typeof buddyPrivateUploadSchema>;
/** One-time keys the server has now, as the library wants to hear it. Always a number, 0 as well: it takes a missing one for "none left". */
export interface BuddyPrivateUploaded {
  one_time_key_counts: { signed_curve25519: number };
}

/** POST /keys/query. An empty list means all devices, and nothing else can be asked. */
export const buddyPrivateQuerySchema = z.strictObject({
  device_keys: z.record(libraryUser, z.array(z.never()).max(0)).refine(someOf(BUDDY_PRIVATE_LIMITS.libraryPeopleMax), "Name at least one person, and not too many."),
  timeout: z.number().int().min(0).max(60_000).optional()
});
/** Somebody you may not write to is left out, as if they had never set it up. Of others: ACTIVE devices only. Of yourself: the one that waits as well,
 *  because the main device must have its keys to compare and sign them, and always all three keys of the identity: an answer without them counts as a
 *  false one in the browser, and private chat stops there. */
export interface BuddyPrivateQueried {
  device_keys: Record<string, Record<string, BuddyPrivateDeviceKeys>>;
  master_keys: Record<string, z.infer<typeof masterKey>>;
  self_signing_keys: Record<string, BuddyPrivateIdentity["self_signing_key"]>;
  /** Of yourself only. */
  user_signing_keys: Record<string, BuddyPrivateIdentity["user_signing_key"]>;
  failures: Record<string, never>;
}

/** POST /keys/claim: one key for each device named. The library names those that wait as well, and those of people whose session broke. */
export const buddyPrivateClaimSchema = z.strictObject({
  one_time_keys: z
    .record(libraryUser, z.record(deviceId, z.literal("signed_curve25519")).refine(someOf(BUDDY_PRIVATE_LIMITS.devicesMax + BUDDY_PRIVATE_LIMITS.waitingMax), "Name one to four devices."))
    .refine(someOf(BUDDY_PRIVATE_LIMITS.libraryPeopleMax), "Name at least one person, and not too many."),
  timeout: z.number().int().min(0).max(60_000).optional()
});
/** Left out, and never a reason to refuse the others: a device that has no key, is not ACTIVE, or belongs to somebody you may not write to. */
export interface BuddyPrivateClaimed {
  one_time_keys: Record<string, Record<string, Record<string, BuddyPrivateOneTimeKey>>>;
  failures: Record<string, never>;
}

const identityKeys = z.strictObject({ master_key: masterKey, self_signing_key: crossKey("self_signing"), user_signing_key: crossKey("user_signing") });
/** The three public keys of a person, as the library sends them, and as `BuddyPrivatePerson.identityKeys` holds them. */
export type BuddyPrivateIdentity = z.infer<typeof identityKeys>;
/** POST /keys/identity, once, from the first device: `keys` and `signatures` are the two requests of `bootstrapCrossSigning`. That device becomes main and
 *  ACTIVE in the same transaction, so there is never an identity without a device. The same three keys again, from the
 *  same device, mean that the answer was lost: they get the first answer, not a 409. So it is with the two signatures below. */
export const buddyPrivateIdentitySchema = z.strictObject({ keys: identityKeys, signatures: signedDevice });
/** POST /devices/:id/approve, from the main device: its request after `verify` of the new one, whose keys must be exactly the ones the server holds. */
export const buddyPrivateApproveSchema = signedDevice;
/** POST /keys/signatures, from a new device: its request after `verify` of the person's own identity. The name inside is the master key itself, and here
 *  too the new signature stands alone. */
export const buddyPrivateSignaturesSchema = signedMaster;

/* ---------- People and chats ---------- */

/** GET /people */
export const buddyPrivatePeopleQuery = z.strictObject({ q: z.string().trim().max(100).optional() });
export interface BuddyPrivatePeople {
  /** Colleagues you may write to. `ready`: they have set it up. */
  people: { person: BuddyPersonView; ready: boolean }[];
  more: boolean;
}
/** POST /chats: the chat with this person, made when there is none. */
export const buddyPrivateChatSchema = z.strictObject({ userId });
export interface BuddyPrivateChatView {
  id: number;
  person: BuddyPersonView;
  /** null: nothing was sent, or everything is past the time messages are kept. */
  lastMessageAt: string | null;
  /** Since when you have it: you opened it, or the first message came. Whether the other person opened it before is not told. */
  createdAt: string;
  /** They have an active device. */
  ready: boolean;
  /** Why you can't send, besides the mode. */
  sendBlock: BuddySendBlock | null;
}
/** GET /chats, newest first. Never a text, a sender or a number of messages. */
export interface BuddyPrivateChats {
  chats: BuddyPrivateChatView[];
}

/* ---------- Messages ---------- */

/** POST /chats/:chatId/messages, from the device of this browser. The same `id` again gives the first answer. */
export const buddyPrivateSendSchema = z
  .strictObject({
    id: messageId,
    /** HMAC-SHA256(opening, bytes of `body`), base64 without "=": the same for every copy. The database holds its 32 bytes. */
    commitment: key32,
    /** For DELETE and SESSION: no push and no dot. */
    silent: z.boolean(),
    copies: z.array(z.strictObject({ deviceId, copy: buddyPrivateCopySchema })).min(1, "A message needs a copy.").max(BUDDY_PRIVATE_LIMITS.copiesMax),
    /** Devices left out because the server said that they are full. Any other device left out is a 409. */
    leftOut: z.array(deviceId).max(BUDDY_PRIVATE_LIMITS.copiesMax).default([])
  })
  .refine((message) => {
    const named = [...message.copies.map((copy) => copy.deviceId), ...message.leftOut];
    return new Set(named).size === named.length;
  }, "Name each device once.");
export type BuddyPrivateSend = z.infer<typeof buddyPrivateSendSchema>;
export type BuddyPrivateSendInput = z.input<typeof buddyPrivateSendSchema>;
export interface BuddyPrivateSent {
  id: string;
  chatId: number;
  seq: number;
  /** The server's time. */
  sentAt: string;
}
/** `details` of the 409 DEVICES. Ask for the keys again, then seal again. Why a device is in `full` is not told: it was closed for a month, this chat has used up its share, or it holds all it can. */
export interface BuddyPrivateDevicesChanged {
  /** All devices a copy is needed for. */
  devices: { userId: string; deviceId: string }[];
  /** Those of them that can't take another copy: name them in `leftOut`. */
  full: string[];
}

/** GET /inbox. `after`: the `id` of the last copy of the page before, only to read on within one round. Every round begins without it.
 *  `removedAfter`: where to read on among the removed ones. It is `removedFrom` of an earlier round at the start of one, and `removedNext` within it. Without it: all of the last `removedDays`. */
export const buddyPrivateInboxQuery = z.strictObject({ after: bigId.optional(), removedAfter: z.string().regex(/^\d{1,15}-\d{1,10}-\d{1,10}$/, "This is not a valid place.").optional() });
export interface BuddyPrivateInboxItem {
  id: string;
  chatId: number;
  seq: number;
  messageId: string;
  /** Whom the server names. Compare them with what the copy proves. */
  senderId: string;
  senderDeviceId: string;
  commitment: string;
  silent: boolean;
  sentAt: string;
  copy: BuddyPrivateCopy;
}
export interface BuddyPrivateInbox {
  /** Oldest first. They stay until they are confirmed one by one. */
  items: BuddyPrivateInboxItem[];
  more: boolean;
  /** For the library, in every answer: how many one-time keys the server has left, and whether its fallback key was not given out yet. */
  keys: { oneTime: number; fallbackUnused: boolean };
  /** Messages the workspace removed, from the first to the last: take their text away here. With the first page of a round, and whenever `removedAfter` is given. */
  removed: { chatId: number; messageId: string }[];
  /** There are more: `removedAfter` for the next request of this round. */
  removedNext: string | null;
  /** To be kept once `removed` is done: `removedAfter` for the next round. It lies a little back, so some are named twice, because one that is removed right now can become visible late.
   *  null: none were asked for. */
  removedFrom: string | null;
}
/** POST /inbox/received: ids, never "everything up to". One that is not yours or is gone is passed over. Answers 204. */
export const buddyPrivateReceivedSchema = z.strictObject({ ids: z.array(bigId).min(1).max(BUDDY_PRIVATE_LIMITS.inboxPage) });
export type BuddyPrivateReceived = z.infer<typeof buddyPrivateReceivedSchema>;

/* ---------- Changes of keys ---------- */

export const buddyPrivateEvents = ["SET_UP", "ASKED", "APPROVED", "REFUSED", "REMOVED", "STARTED_AGAIN"] as const;
export type BuddyPrivateEventKind = (typeof buddyPrivateEvents)[number];
/** Only of yourself. Contacts don't learn who asked or was refused. */
export const BUDDY_PRIVATE_OWN_EVENTS: readonly BuddyPrivateEventKind[] = ["ASKED", "REFUSED"];
/** GET /events/:userId: of yourself, or of somebody you have a private chat with. Newest first, at most `eventsPage`.
 *
 *  SOMEBODY WHO BLOCKED YOU LOOKS LIKE SOMEBODY WHOSE DEVICES ARE GONE, and nobody says which it is. After an unblock everything is as it was before: `identityVersion` is lower
 *  than the last time, the REMOVED events of that moment are missing, and the same devices with the same keys are back. None of that is an attack, and an empty list with REMOVED
 *  does not prove that a device is gone for good. */
export interface BuddyPrivateEvents {
  userId: string;
  identityVersion: number;
  /** Their active devices, for "What the server says" beside what this device saw itself. */
  devices: { id: string; name: string; main: boolean; createdAt: string }[];
  /** `id` only tells them apart. It has no order. */
  events: { id: string; what: BuddyPrivateEventKind; deviceName: string; at: string }[];
}

/* ---------- Reports ---------- */

export const buddyReportProofs = ["PROVEN", "NOT_PROVEN", "NO_TRACE"] as const;
/** PROVEN: it is what the author's device sent. NOT_PROVEN: the server has nothing left to compare it with. NO_TRACE: it has nothing, and nothing that explains why. Only a reviewer hears
 *  the last one: the answer to the reporter says NOT_PROVEN. */
export type BuddyReportProof = (typeof buddyReportProofs)[number];
/** One message as the reporter's device holds it: `body` is the exact text that was sealed, never written again, because it is compared with the
 *  commitment as it is. Its id, sender and device stand in it: read it with the schema of buddy-private-envelope.ts. */
const opened = z.strictObject({ body: z.string().min(2).max(BUDDY_PRIVATE_LIMITS.reportedBodyMax), opening: key32 });
/** POST /reports. Reviewers can read what is in here, and nothing else. */
export const buddyPrivateReportSchema = z.strictObject({
  chatId: z.number().int().min(1).max(2_147_483_647),
  reason: z.enum(buddyReportReasons, "Choose a reason."),
  note: z.string().trim().max(BUDDY_REPORT_LIMITS.noteMax, `Use ${BUDDY_REPORT_LIMITS.noteMax} characters or fewer.`).optional(),
  message: opened,
  /** Oldest first. */
  earlier: z.array(opened).max(BUDDY_PRIVATE_LIMITS.reportEarlier, `Add ${BUDDY_PRIVATE_LIMITS.reportEarlier} earlier messages or fewer.`).default([])
});
export type BuddyPrivateReportInput = z.input<typeof buddyPrivateReportSchema>;
export interface BuddyPrivateReported {
  messageId: string;
  at: string;
  proof: BuddyReportProof;
}
