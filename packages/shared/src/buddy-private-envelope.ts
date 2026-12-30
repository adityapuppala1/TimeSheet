/**
 * WHAT: the text of a private message, as one device seals it for another (docs/superpowers/plans/2026-12-29-buddy-chat-private.md, section 6).
 *
 * TWO LAYERS. `body` is the exact JSON text of the message, the same in every copy. It is kept as a string, so that nobody has to write it
 * again to check it. The wrapper around it holds what the check needs (`opening`) and what hides the length (`pad`).
 *
 * The server never sees either of them, except in a report: then it reads the same `body` with the same schema.
 *
 * AROUND THEM is the sealed copy (`buddyPrivateCopySchema`), which the server passes on. It takes nothing else, and neither does the browser.
 */
import { z } from "zod";

export const BUDDY_PRIVATE_ENVELOPE = {
  version: 1,
  textMax: 8000,
  /** Random bytes that open the commitment. */
  openingBytes: 32,
  /** The whole wrapper, as UTF-8, is filled up to one of these. The longest text fits into the last one, however it is escaped. */
  sizes: [256, 1024, 4096, 16_384, 65_536],
  /** Devices of the other person that `seen` can name. More than anybody ever has at a time, because removed ones stay in it. */
  seenMax: 50,
  /** Numbers that `gaveUp` can name. */
  gaveUpMax: 50,
  /** A sealed copy in base64. The largest wrapper gives about 90,000. */
  copyBodyMax: 100_000
} as const;

export const buddyPrivateKinds = ["TEXT", "DELETE", "SESSION"] as const;
export type BuddyPrivateKind = (typeof buddyPrivateKinds)[number];

/** Of a workspace, a person or a device. */
const id = z.string().regex(/^[\w-]{1,64}$/);
/** 32 bytes in base64 without "=". */
const bytes32 = z.string().regex(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/);
const count = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const head = {
  v: z.literal(BUDDY_PRIVATE_ENVELOPE.version),
  workspace: id,
  from: id,
  fromDevice: id,
  to: id,
  /** Made by the sender's device. Shown once, whatever arrives again. */
  id: z.uuid(),
  /** The number of this message among those of this device in this chat, from 1. */
  n: count
};
const common = {
  ...head,
  /** SHA-256 of the `body` this device sent before in this chat. null for its first. */
  prev: bytes32.nullable(),
  /** The highest `n` it has from each device of the other person. */
  seen: z.record(id, count).refine((seen) => Object.keys(seen).length <= BUDDY_PRIVATE_ENVELOPE.seenMax),
  /** The sender's clock. */
  at: z.iso.datetime(),
  /**
   * Numbers of this device before `n` whose message it gave up after the server may have got it: the newest ones, from small to large. No other message will ever have them. The reader
   * says nothing about their absence, and takes the text away if one came after all. Left out when there are none. A device speaks only of its own numbers here, so it can do no more
   * with it than with a DELETE.
   */
  gaveUp: z.array(count).min(1).max(BUDDY_PRIVATE_ENVELOPE.gaveUpMax).optional()
};

/** What `body` says once it is parsed. Strict: a field nobody knows makes the message invalid, a new one needs a new `v`. */
export const buddyPrivateBodySchema = z
  .discriminatedUnion("kind", [
    /** `replyTo`: the id of a message. It is looked up on the reader's device, and may be missing there. */
    z.strictObject({ ...common, kind: z.literal("TEXT"), text: z.string().min(1).max(BUDDY_PRIVATE_ENVELOPE.textMax), replyTo: z.uuid().optional() }),
    /** `deletes`: a message of the same sender. */
    z.strictObject({ ...common, kind: z.literal("DELETE"), deletes: z.uuid() }),
    /** Says nothing. It gives two devices a new session after the old one broke. */
    z.strictObject({ ...common, kind: z.literal("SESSION") })
  ])
  .refine((body) => (body.n === 1) === (body.prev === null))
  .refine(({ n, gaveUp = [] }) => gaveUp.every((one, at) => one < (gaveUp[at + 1] ?? n)));
export type BuddyPrivateBody = z.infer<typeof buddyPrivateBodySchema>;

/** What every version has, so that a message from a newer app can be told from a broken one: "Update TimeSphere to see this message." */
export const buddyPrivateHeadSchema = z.object({ ...head, v: count, kind: z.string().min(1).max(40) });
export type BuddyPrivateHead = z.infer<typeof buddyPrivateHeadSchema>;

const largest = BUDDY_PRIVATE_ENVELOPE.sizes[BUDDY_PRIVATE_ENVELOPE.sizes.length - 1];
export const buddyPrivateSealedSchema = z.strictObject({
  body: z.string().min(2).max(largest),
  opening: bytes32,
  /** Spaces. */
  pad: z.string().max(largest).regex(/^ *$/)
});
export type BuddyPrivateSealed = z.infer<typeof buddyPrivateSealedSchema>;

/** The size a wrapper of `bytes` is filled up to, or null when it is too long for all of them. */
export const buddyPrivateSizeFor = (bytes: number): number | null => BUDDY_PRIVATE_ENVELOPE.sizes.find((size) => size >= bytes) ?? null;

/**
 * What the library made for one device: the key of the sending device, and exactly one entry, named after the key of the receiving one. Strict,
 * because a reader of the library stumbles over what others add: a field nested deep enough stopped a whole browser.
 */
export const buddyPrivateCopySchema = z.strictObject({
  algorithm: z.literal("m.olm.v1.curve25519-aes-sha2"),
  sender_key: bytes32,
  ciphertext: z
    .record(
      bytes32,
      z.strictObject({
        /** 0: the first ones of a session. 1: all others. */
        type: z.union([z.literal(0), z.literal(1)]),
        body: z.string().max(BUDDY_PRIVATE_ENVELOPE.copyBodyMax).regex(/^[A-Za-z0-9+/]+$/)
      })
    )
    .refine((entries) => Object.keys(entries).length === 1)
});
export type BuddyPrivateCopy = z.infer<typeof buddyPrivateCopySchema>;
