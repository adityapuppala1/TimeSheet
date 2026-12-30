/**
 * WHAT: what the engine keeps on this device beside the row about trust (trust.ts): messages, and how far each device has counted. All of it lies
 * sealed in the vault. `Book` is the only one that writes it.
 *
 * NEVER WRITTEN UNCHECKED. A tab that was frozen may wake up between reading a row and writing it. So a row is written only over the one it was
 * made from (`Vault.look`, `seen`), and the lock is asked for between the two. Several rows go together: all are there after a crash, or none.
 *
 * A PERSON'S CHAT GOES BY THE PERSON, never by the server's chat number: the server could put a message into another one. Whose number it is was written
 * down the first time (`ChatRow`), and never changes.
 */
import type { BuddyPrivateBody, BuddyPrivateSealed, BuddyPrivateSendInput } from "@timesheet/shared";
import { PrivateProblem } from "./problem";
import { RowChanged, type Seen, type Vault, type VaultChange, type VaultKind } from "./vault";

/** TEXT. DELETED: its sender took it back, and the text is gone here. NEWER: "Update TimeSphere to see this message." LOST: "This message couldn't be
 *  opened here. Ask for it again." STRANGE: "A message didn't belong here." REMOVED: "Removed by the workspace." */
export type KeptKind = "TEXT" | "DELETED" | "NEWER" | "LOST" | "STRANGE" | "REMOVED";
export interface KeptMessage {
  is: KeptKind;
  /** The other person of the chat. */
  other: string;
  /** Proven, but for LOST: there it is what the server says. */
  from: string;
  device: string;
  id: string;
  /** Of the sending device in this chat. null: not known. */
  n: number | null;
  text: string | null;
  replyTo: string | null;
  /** The sender's clock. */
  at: string | null;
  /** From the server: its place among all devices, and its clock. */
  seq: number;
  sentAt: string;
  /** When this device got it, a number that only grows here. */
  got: number;
  /** What a report has to hold, exactly as it was sealed. */
  sealed: Pick<BuddyPrivateSealed, "body" | "opening"> | null;
  /** Of one's own: how many devices of the other person were left out, because the server said that they can't take more: "Asha has to open Private chat on that device before it gets
   *  more messages from you." */
  leftOut?: number;
  /** Of what was sealed, to tell a repetition from another message with the same number. Gone with the text. */
  hash?: string;
  /** What its device had from each device of the reader's side when it was written. */
  seen?: Record<string, number>;
  /** Of STRANGE: about so many came one after another, if more than one. */
  times?: number;
}

/** Messages that should be here and are not. `next`: the hash that the message after them names for the last of them. */
export interface Gap {
  from: number;
  to: number;
  next: string | null;
  /** From before this device knew the sender's: "New devices start empty." Nothing is said about them. */
  before?: true;
}
/** What came from one device of the chat, one's own others included. */
export interface InRow {
  row: "IN";
  other: string;
  from: string;
  device: string;
  /** The highest number, and the hash of that message. */
  n: number;
  hash: string;
  gaps: Gap[];
  /** Numbers whose `prev` was not the message before them. */
  broken: number[];
  /** There were more gaps than are kept. The number after the last one that was let go. */
  letGo?: number;
  /** Numbers that the device gave up itself: nothing is missing there. */
  gaveUp?: number[];
  /** The last messages without a line of their own, by number and hash. */
  quiet?: [n: number, hash: string][];
  /** How much of what THIS device sent it had, by its last message. null: it named none. */
  hasOfMine: number | null;
  /** Its clock, at the first and the last message. */
  since: string;
  at: string;
}
/** A finished request that waits for its answer. */
export interface OpenRequest {
  chatId: number;
  body: BuddyPrivateBody;
  sealed: BuddyPrivateSealed;
  request: BuddyPrivateSendInput;
  /** The identity it was sealed for, and the persons of its copies in their order: checked again before every try. */
  key: string;
  people: string[];
  /** Devices of the other person among `request.leftOut`. */
  leftOut: number;
  /** Why it was stopped. After a reload it is still so. */
  why: string | null;
  /** While it is stopped: whether a request with it had left. */
  left: boolean;
}
/** A text, or "Delete for both", that has no number yet: written down before anything is asked of the server. */
export interface WaitingText {
  id: string;
  chatId: number;
  say: { kind: "TEXT"; text: string; replyTo?: string } | { kind: "DELETE"; deletes: string };
  at: string;
  /** The identity it was written to. null: nobody had seen one yet. */
  key: string | null;
}
/** What this device sent in a chat, and what it still has to send. */
export interface OutRow {
  row: "OUT";
  other: string;
  /** The highest number that was given to a message. Once a request with it has left, no other message gets it. */
  n: number;
  hash: string | null;
  /** The last one, as long as nobody knows whether the server has it. */
  open: OpenRequest | null;
  /** Numbers of messages that were given up after they may have arrived. Every message says them again, because the one before may not have come. */
  gaveUp?: number[];
  /** What comes after `open`, in its order. It leaves this list in the same writing in which it becomes `open`, or is taken away. */
  waits?: WaitingText[];
  /** Why nothing of `waits` leaves until `retry`. */
  why?: string | null;
}
/** Whose chat a number of the server is. */
export interface ChatRow {
  row: "CHAT";
  id: number;
  person: string;
  /** As the server named them then. */
  name: string;
}
/** How far the list of removed messages was read (`removedFrom` of GET /inbox). */
export interface RemovedRow {
  row: "REMOVED";
  from: string;
}
export interface ReadRow {
  row: "READ";
  other: string;
  /** Up to this `got`. */
  got: number;
}
/** A message that was deleted before it came. */
export interface GoneRow {
  row: "GONE";
  other: string;
  from: string;
  id: string;
}
export interface RepairRow {
  row: "REPAIR";
  at: number;
}
/** What this device saw itself of somebody's keys, to be held beside what the server says. */
export interface SawRow {
  row: "SAW";
  person: string;
  key: string;
  devices: string[];
  /** Oldest first. */
  changes: { at: string; what: "KEY" | "DEVICE_ADDED" | "DEVICE_GONE"; device?: string }[];
}
export type EventRow = InRow | OutRow | ReadRow | GoneRow | RepairRow | SawRow | ChatRow | RemovedRow;

/** As a JSON list, so that no two different lists give the same name. */
const name = (...parts: string[]) => JSON.stringify(parts);
export const rowId = {
  message: (one: Pick<KeptMessage, "other" | "from" | "device" | "id">) => name(one.other, one.from, one.device, one.id),
  in: (other: string, from: string, device: string) => name("in", other, from, device),
  out: (other: string) => name("out", other),
  read: (other: string) => name("read", other),
  gone: (other: string, from: string, id: string) => name("gone", other, from, id),
  repair: (person: string, key: string) => name("repair", person, key),
  saw: (person: string) => name("saw", person),
  chat: (id: number) => name("chat", String(id)),
  removed: name("removed")
} as const;

/** Written once, together with the set-up: whose stores these are. */
export interface DeviceNote {
  id: string;
  /** It joined, so another device made the identity. The server's word about that is not asked again: it could make this one give out a new identity. */
  joining: boolean;
}
export const DEVICE_NOTE = { kind: "note", id: "device" } as const;

type Place = { kind: VaultKind; id: string };
/** What becomes of the rows that were asked for, in their order. undefined: that one stays as it is. */
export type Changed = { rows?: unknown[]; more?: VaultChange[] };

const TRIES = 3;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class Book {
  constructor(
    private readonly vault: Vault,
    /** Throws CLOSED when this tab has lost the lock (`Olm.mustHold`). */
    private readonly mustHold: () => Promise<void>
  ) {}

  /**
   * Reads these rows, lets `next` say what becomes of them, and writes all of it as one, or nothing. `next` is asked again with newer rows when another
   * tab wrote meanwhile. A passing fault of the browser's database is tried again: a message that was opened and isn't saved is lost here.
   */
  async change(places: Place[], next: (held: unknown[]) => Changed | null): Promise<void> {
    for (let fails = 0; ; ) {
      try {
        const held = await Promise.all(places.map(({ kind, id }) => this.vault.look<unknown>(kind, id)));
        await this.mustHold();
        const changed = next(held.map((row) => row.value));
        if (!changed) return;
        const rows = places.flatMap((place, at) => written(place, changed.rows?.[at], held[at].seen));
        const all = [...rows, ...(changed.more ?? [])];
        if (all.length) await this.vault.write(all);
        return;
      } catch (error) {
        if (error instanceof RowChanged) continue;
        if (error instanceof PrivateProblem || ++fails === TRIES) throw error;
        await this.mustHold();
        await pause(50 * fails);
      }
    }
  }
}
const written = (place: Place, value: unknown, seen: Seen): VaultChange[] => (value === undefined ? [] : [{ ...place, value, seen }]);
