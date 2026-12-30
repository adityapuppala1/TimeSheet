/**
 * WHAT: what is inside a sealed copy (schemas: packages/shared/src/buddy-private-envelope.ts). The library says which device sealed a copy.
 * Whether it belongs into this chat, and is the text the server has the commitment of, is checked here.
 *
 * USE: `packEnvelope(body)` once for a message, and `content` into every copy. `commitment` goes to the server with it. Keep `hash`: it is `prev` of
 * the next message. `readEnvelope` with what `Olm` proved and what the server said. Whether something is missing before it (`n`, `prev`, `seen`)
 * is for the caller to see, who knows the messages before.
 */
import {
  BUDDY_PRIVATE_ENVELOPE,
  buddyPrivateBodySchema,
  buddyPrivateHeadSchema,
  buddyPrivateKinds,
  buddyPrivateSealedSchema,
  buddyPrivateSizeFor,
  type BuddyPrivateBody,
  type BuddyPrivateHead,
  type BuddyPrivateSealed
} from "@timesheet/shared";
import { PrivateProblem } from "./problem";
import { fromBase64, hmac, hmacFits, hmacKey, randomBytes, sha256, toBase64, utf8 } from "./webcrypto";

export interface PackedEnvelope {
  content: BuddyPrivateSealed;
  /** HMAC-SHA256(opening, bytes of `body`), base64 without "=". It says nothing about the text, and binds the sender to it. */
  commitment: string;
  /** SHA-256 of `body`, base64 without "=". */
  hash: string;
}

export async function packEnvelope(message: BuddyPrivateBody): Promise<PackedEnvelope> {
  const checked = buddyPrivateBodySchema.safeParse(message);
  if (!checked.success) throw new PrivateProblem("NOT_A_MESSAGE");
  const body = JSON.stringify(checked.data);
  const opening = randomBytes(BUDDY_PRIVATE_ENVELOPE.openingBytes);
  const content = { body, opening: toBase64(opening), pad: "" };
  const length = utf8(JSON.stringify(content)).length;
  const size = buddyPrivateSizeFor(length);
  if (!size) throw new PrivateProblem("NOT_A_MESSAGE");
  content.pad = " ".repeat(size - length);
  const [commitment, hash] = await Promise.all([hmac(await hmacKey(opening), utf8(body)), bodyHash(body)]);
  return { content, commitment: toBase64(commitment), hash };
}

export const bodyHash = async (body: string) => toBase64(await sha256(utf8(body)));

export interface ExpectedEnvelope {
  workspace: string;
  /** The person of this device, and the other person of the chat the server put it into. */
  me: string;
  other: string;
  /** Proven by the library. */
  sender: { person: string; device: string };
  /** From the server. The same for all copies of a message, so two devices can't get different texts. */
  commitment: string;
}
export type ReadEnvelope =
  | { ok: true; message: BuddyPrivateBody; sealed: BuddyPrivateSealed; hash: string }
  /** Belongs here, but a newer app wrote it: "Update TimeSphere to see this message." */
  | { ok: false; why: "NEWER"; head: BuddyPrivateHead; sealed: BuddyPrivateSealed; hash: string }
  | { ok: false; why: "NOT_VALID" | "OTHER_TEXT" | "DOES_NOT_BELONG_HERE" };

export async function readEnvelope(content: unknown, expected: ExpectedEnvelope): Promise<ReadEnvelope> {
  const wrapper = buddyPrivateSealedSchema.safeParse(content);
  if (!wrapper.success) return { ok: false, why: "NOT_VALID" };
  const sealed = wrapper.data;
  if (!(await commitmentFits(sealed, expected.commitment))) return { ok: false, why: "OTHER_TEXT" };
  const parsed = parse(sealed.body);
  const head = buddyPrivateHeadSchema.safeParse(parsed);
  if (!head.success) return { ok: false, why: "NOT_VALID" };
  if (!belongsHere(head.data, expected)) return { ok: false, why: "DOES_NOT_BELONG_HERE" };
  // A name that stands twice, or another spelling: two readers could see two texts in it. Our own sender writes it exactly like this.
  if (head.data.v <= BUDDY_PRIVATE_ENVELOPE.version && JSON.stringify(parsed) !== sealed.body) return { ok: false, why: "NOT_VALID" };
  const hash = await bodyHash(sealed.body);
  if (head.data.v > BUDDY_PRIVATE_ENVELOPE.version || !buddyPrivateKinds.some((kind) => kind === head.data.kind)) return { ok: false, why: "NEWER", head: head.data, sealed, hash };
  const message = buddyPrivateBodySchema.safeParse(parsed);
  return message.success ? { ok: true, message: message.data, sealed, hash } : { ok: false, why: "NOT_VALID" };
}

/** Between these two people, in either direction: a copy of what I sent from another device of mine comes here too. */
function belongsHere(head: BuddyPrivateHead, { workspace, me, other, sender }: ExpectedEnvelope) {
  const theirs = head.from === other && head.to === me;
  const mine = head.from === me && head.to === other;
  return head.workspace === workspace && head.from === sender.person && head.fromDevice === sender.device && (theirs || mine);
}

async function commitmentFits(sealed: BuddyPrivateSealed, commitment: string) {
  try {
    return await hmacFits(await hmacKey(fromBase64(sealed.opening)), utf8(sealed.body), fromBase64(commitment));
  } catch {
    return false; // not base64
  }
}

function parse(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}
