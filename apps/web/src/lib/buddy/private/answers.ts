/**
 * WHAT: the form of everything the server answers to Private chat. Between it and this browser may stand a proxy that answers with a page of its own, and
 * the server may be a liar. Nothing of an answer is used before it was checked here, and one of another form counts as no answer: nobody knows then whether the server did it, so nothing
 * is lost, nothing counts as sent, and it is asked again.
 *
 * NOT CHECKED HERE. Fields nobody knows are passed over, so that a newer server can add some. A waiting copy that is broken must not keep the others of its page from being opened, so
 * receiving.ts looks at each by itself. And of answers about keys only the frame is: Olm holds them against the person's own keys, and has to see a wrong one to say so.
 */
import {
  BUDDY_PRIVATE_CODES,
  buddyPrivateDeviceStates,
  buddyPrivateEvents,
  buddyReportProofs,
  type BuddyPrivateChats,
  type BuddyPrivateChatView,
  type BuddyPrivateDevicesChanged,
  type BuddyPrivateEvents,
  type BuddyPrivateInbox,
  type BuddyPrivateNewDevice,
  type BuddyPrivatePeople,
  type BuddyPrivateReported,
  type BuddyPrivateSent,
  type BuddyPrivateShare,
  type BuddyPrivateState
} from "@timesheet/shared";
import { z } from "zod";
import { NO_ANSWER, PrivateRefusal } from "./refusal";

const id = z.string().regex(/^[\w-]{1,64}$/);
const number = z.number().int().min(1);
const time = z.iso.datetime();
const text = z.string().max(2_000);
/** 32 bytes in base64 without "=". */
const share = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/);
/** `id` is empty for somebody who was erased. */
const person = z.object({ id: z.union([id, z.literal("")]), name: text, avatarUrl: z.string().nullable(), designation: z.string().nullable(), active: z.boolean() });
const chat = z.object({ id: number, person, lastMessageAt: time.nullable(), createdAt: time, ready: z.boolean(), sendBlock: z.string().nullable() });
const device = z.object({ id, name: text, main: z.boolean(), createdAt: time });

const state = z.object({
  mode: z.enum(["ON", "TRIAL", "STOPPED"]),
  reason: z.string().nullable(),
  trial: z.object({ until: z.string(), peopleMax: z.number() }).nullable(),
  me: z.object({ id, workspaceId: id }),
  hasIdentity: z.boolean(),
  identityVersion: z.number(),
  deviceVersion: z.number(),
  devices: z.array(device.extend({ state: z.enum(buddyPrivateDeviceStates).exclude(["REMOVED"]), lastSeenAt: time })),
  hereId: id.nullable(),
  remembered: z.boolean(),
  waiting: z.boolean(),
  retentionDays: number.nullable(),
  now: time
});
const newDevice = z.object({ deviceId: id, share, joining: z.boolean() });
const events = z.object({
  userId: id,
  identityVersion: z.number(),
  devices: z.array(device),
  events: z.array(z.object({ id: z.string(), what: z.enum(buddyPrivateEvents), deviceName: text, at: time }))
});
const place = z.string().regex(/^\d{1,15}-\d{1,10}-\d{1,10}$/).nullable();
const inbox = z.object({
  items: z.array(z.unknown()),
  more: z.boolean(),
  keys: z.object({ oneTime: z.number().int().min(0), fallbackUnused: z.boolean() }),
  removed: z.array(z.object({ chatId: number, messageId: z.string() })),
  removedNext: place,
  removedFrom: place
});
const devicesChanged = z.object({ devices: z.array(z.object({ userId: id, deviceId: id })), full: z.array(id) });

/** What `given` is, checked. PrivateRefusal NO_ANSWER for anything else. `as` names the type of the contract: the schemas above leave a few names of codes as words. */
const reader =
  <T>(schema: z.ZodType) =>
  (given: unknown): T => {
    const read = schema.safeParse(given);
    if (!read.success) throw new PrivateRefusal(NO_ANSWER);
    return read.data as T;
  };

const keysOf = (...names: string[]) => z.object(Object.fromEntries(names.map((name) => [name, z.record(z.string(), z.unknown()).optional()])));
/** An object as it came: what more is in it is for Olm to see. */
const loose = (schema: z.ZodType) => (given: unknown) => {
  reader(schema)(given);
  return given;
};

export const answers = {
  state: reader<BuddyPrivateState>(state),
  newDevice: reader<BuddyPrivateNewDevice>(newDevice),
  share: reader<BuddyPrivateShare>(newDevice.omit({ joining: true })),
  people: reader<BuddyPrivatePeople>(z.object({ people: z.array(z.object({ person: person.extend({ id }), ready: z.boolean() })), more: z.boolean() })),
  chats: reader<BuddyPrivateChats>(z.object({ chats: z.array(chat) })),
  chat: reader<BuddyPrivateChatView>(chat),
  events: reader<BuddyPrivateEvents>(events),
  inbox: reader<BuddyPrivateInbox>(inbox),
  /** About this very message, and no other one. */
  sent: (chatId: number, messageId: string) => reader<BuddyPrivateSent>(z.object({ id: z.literal(messageId), chatId: z.literal(chatId), seq: number, sentAt: time })),
  reported: reader<BuddyPrivateReported>(z.object({ messageId: id, at: time, proof: z.enum(buddyReportProofs) })),
  uploaded: loose(z.object({ one_time_key_counts: z.object({ signed_curve25519: z.number().int().min(0) }) })),
  queried: loose(keysOf("device_keys", "master_keys", "self_signing_keys", "user_signing_keys")),
  claimed: loose(z.object({ one_time_keys: z.record(z.string(), z.record(z.string(), z.record(z.string(), z.unknown()))) })),
  /** 204, or an object that says nothing. A page of a proxy is a text. */
  nothing: reader<unknown>(z.union([z.literal(""), z.null(), z.undefined(), z.looseObject({})]))
} as const;

/** What a 409 DEVICES says, if it is one and has the right form. */
export function devicesChangedIn(error: unknown): BuddyPrivateDevicesChanged | null {
  if (!(error instanceof PrivateRefusal) || error.code !== BUDDY_PRIVATE_CODES.DEVICES) return null;
  const read = devicesChanged.safeParse(error.details);
  return read.success ? read.data : null;
}
