/**
 * WHAT: whether something is missing between messages, and in which order they stand. The server can hold back, leave out, repeat and mix up what it
 * can't open. Each device counts its messages in a chat (`n`), names the one before (`prev`), and says which numbers it gave up itself (`gaveUp`).
 * Nothing here asks anybody: rows in, answers out.
 */
import type { BuddyPrivateBody } from "@timesheet/shared";
import type { Gap, InRow, KeptMessage } from "./rows";

/** A sender could name numbers with more holes than anybody can keep. Then the oldest ones become one (`letGo`). */
const MOST = 100;
const MOST_GIVEN_UP = 500;
/** Clocks of two devices may differ by this much before anything is said about it. */
export const CLOCK_MS = 5 * 60_000;

/** Of a message that a newer app wrote, only the first three are known. */
type Counted = Pick<BuddyPrivateBody, "from" | "fromDevice" | "n"> & Partial<Pick<BuddyPrivateBody, "kind" | "prev" | "at" | "seen" | "gaveUp">>;
export interface Placed {
  row: InRow;
  /** NEXT: as it should be, or after a gap. LATE: it fills a gap. KNOWN: this number was here already. */
  is: "NEXT" | "LATE" | "KNOWN";
  /** Of KNOWN: what had this number, as far as the row knows. If it is the same, this is only a repetition. */
  hash?: string;
}

/** `here`: the device of this browser. `sentAt`: the server's time. */
export function placeOf(row: InRow | undefined, other: string, here: string, message: Counted, hash: string, sentAt: string): Placed {
  const { from, fromDevice: device, n, prev = null, at = sentAt, seen } = message;
  const said = seen ? { hasOfMine: Object.hasOwn(seen, here) ? seen[here] : null, at } : { hasOfMine: row?.hasOfMine ?? null, at: row?.at ?? at };
  const noted = { ...givenUpIn(row, message), ...quietIn(row, message, hash) };
  if (!row) {
    const gaps: Gap[] = n > 1 ? [{ from: 1, to: n - 1, next: prev, before: true }] : [];
    return { is: "NEXT", row: { row: "IN", other, from, device, n, hash, gaps, broken: [], since: at, ...said, ...noted } };
  }
  if (n === row.n + 1) return { is: "NEXT", row: keep({ ...row, ...said, ...noted, n, hash, broken: message.prev === undefined || prev === row.hash ? row.broken : [...row.broken, n] }) };
  if (n > row.n) return { is: "NEXT", row: keep({ ...row, ...said, ...noted, n, hash, gaps: [...row.gaps, { from: row.n + 1, to: n - 1, next: prev }] }) };

  const gap = row.gaps.find((one) => one.from <= n && n <= one.to);
  if (!gap) return { is: "KNOWN", row, hash: n === row.n ? row.hash : row.quiet?.find(([one]) => one === n)?.[1] };
  const parts: Gap[] = [
    { ...gap, to: n - 1, next: prev },
    // One from before this device is here, so it was there when the ones after it were written.
    { from: n + 1, to: gap.to, next: gap.next }
  ].filter((part) => part.from <= part.to);
  // The message after it named another one.
  const another = n === gap.to && gap.next !== null && gap.next !== hash;
  return { is: "LATE", row: keep({ ...row, ...noted, gaps: row.gaps.flatMap((one) => (one === gap ? parts : [one])), broken: another ? [...row.broken, n + 1] : row.broken }) };
}
const newest = <T>(all: T[]) => all.slice(-MOST);
/** What can't be kept is not forgotten: before `letGo` something is missing. */
function keep(row: InRow): InRow {
  const [gaps, broken] = [newest(row.gaps), newest(row.broken)];
  const over = [...row.gaps.slice(0, -MOST).map((gap) => gap.to + 1), ...row.broken.slice(0, -MOST)];
  return { ...row, gaps, broken, ...(over.length ? { letGo: Math.max(row.letGo ?? 0, ...over) } : {}) };
}
function givenUpIn(row: InRow | undefined, { gaveUp }: Counted): Pick<InRow, "gaveUp"> {
  return gaveUp ? { gaveUp: [...new Set([...(row?.gaveUp ?? []), ...gaveUp])].sort((a, b) => a - b).slice(-MOST_GIVEN_UP) } : {};
}
function quietIn(row: InRow | undefined, { kind, n }: Counted, hash: string): Pick<InRow, "quiet"> {
  return kind && kind !== "TEXT" ? { quiet: newest([...(row?.quiet ?? []), [n, hash] as [number, string]]) } : {};
}
/** Whether something is missing in it that its device didn't give up. */
const isOpen = (gap: Gap, { gaveUp = [] }: InRow) => gap.to - gap.from + 1 > gaveUp.filter((n) => gap.from <= n && n <= gap.to).length;

/* ---------- As it is shown ---------- */

export type PrivateLine =
  | {
      line: "MESSAGE";
      message: KeptMessage;
      /** The server gave it in another order than it was written: before one that its writer had already, or that the same device had written before. */
      moved: boolean;
      /** Whoever wrote it had not received the message of the other person above it: "Written before this message arrived." It may be an answer to an earlier one. */
      crossed: boolean;
      /** The two clocks differ: show both times. */
      clocks: boolean;
    }
  /** "A message from Asha is missing here." */
  | { line: "MISSING"; from: string; key: string }
  /** "There are earlier messages from Asha that this device doesn't have." So it is on a new device, and also when the first ones were held back: nobody here can tell which. */
  | { line: "EARLIER"; from: string; key: string };

const byDevice = (one: { from: string; device: string }) => JSON.stringify([one.from, one.device]);

interface Standing {
  message: KeptMessage;
  moved: boolean;
  crossed: boolean;
}
/** The server's order between devices, and always their own order within one. */
function inOrder(messages: readonly KeptMessage[]): Standing[] {
  const places = [...messages].sort((a, b) => a.seq - b.seq || a.got - b.got);
  const queues = new Map<string, KeptMessage[]>();
  for (const one of places) if (one.n !== null) queues.set(byDevice(one), [...(queues.get(byDevice(one)) ?? []), one]);
  for (const queue of queues.values()) queue.sort((a, b) => a.n! - b.n!);
  const lines = places.map((place) => {
    const message = place.n === null ? place : queues.get(byDevice(place))!.shift()!;
    return { message, moved: message !== place, crossed: false };
  });
  holdAgainstSeen(lines);
  return lines;
}

/** Each message says which ones of the other person its device had (`seen`). That the server can't change. */
function holdAgainstSeen(lines: Standing[]) {
  const has = ({ seen = {} }: KeptMessage, device: string) => (Object.hasOwn(seen, device) ? seen[device] : 0);
  /** The last one of each person, going down. */
  const above = new Map<string, KeptMessage>();
  for (const line of lines) {
    const { message } = line;
    const [one] = [...above].filter(([from]) => from !== message.from).map(([, last]) => last);
    if (message.seen && one) line.crossed = one.n! > has(message, one.device);
    if (message.n !== null) above.set(message.from, message);
  }
  /** The lowest number of each device, going up: one that a message had already must not stand under it. */
  const below = new Map<string, { from: string; n: number }>();
  for (const line of [...lines].reverse()) {
    const { message } = line;
    for (const [device, { from, n }] of below) if (from !== message.from && n <= has(message, device)) line.moved = true;
    if (message.n !== null) below.set(message.device, { from: message.from, n: Math.min(message.n, below.get(message.device)?.n ?? message.n) });
  }
}

/** All of one chat. `ins`: the rows of its devices. */
export function linesOf(messages: readonly KeptMessage[], ins: readonly InRow[]): PrivateLine[] {
  // For each device the numbers before which something is missing.
  const holes = new Map(
    ins.map((row) => {
      const gaps = row.gaps.filter((gap) => !gap.before && isOpen(gap, row)).map((gap) => gap.to + 1);
      return [byDevice(row), [...new Set([...(row.letGo ? [row.letGo] : []), ...gaps, ...row.broken])].sort((a, b) => a - b)];
    })
  );
  const missing = (from: string, device: string, n: number): PrivateLine => ({ line: "MISSING", from, key: JSON.stringify([from, device, n]) });
  const earlier = new Map(ins.filter((row) => row.gaps.some((gap) => gap.before && isOpen(gap, row))).map((row) => [byDevice(row), { line: "EARLIER" as const, from: row.from, key: JSON.stringify([row.from, row.device, "earlier"]) }]));
  const lines: PrivateLine[] = [];
  for (const { message, moved, crossed } of inOrder(messages)) {
    if (message.n !== null) {
      const device = byDevice(message);
      const first = earlier.get(device);
      if (first) lines.push(first);
      earlier.delete(device);
      const open = holes.get(device);
      while (open?.length && open[0] <= message.n) lines.push(missing(message.from, message.device, open.shift()!));
    }
    lines.push({ line: "MESSAGE", message, moved, crossed, clocks: message.at !== null && Math.abs(Date.parse(message.at) - Date.parse(message.sentAt)) > CLOCK_MS });
  }
  // What came after them had no text.
  for (const row of ins) for (const n of holes.get(byDevice(row)) ?? []) lines.push(missing(row.from, row.device, n));
  return [...earlier.values(), ...lines];
}

/**
 * "Asha hasn't received your last 2 messages.": by what their device that wrote last says it has from this one. Messages that crossed don't count, nor
 * those from before that device was there.
 */
export function notReceived(messages: readonly KeptMessage[], ins: readonly InRow[], me: string, here: string): number {
  const last = ins.filter((row) => row.from !== me).sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
  if (!last) return 0;
  const { hasOfMine } = last;
  const [since, until] = [Date.parse(last.since) + CLOCK_MS, Date.parse(last.at) - CLOCK_MS];
  return messages.filter((one) => {
    if (one.is !== "TEXT" || one.from !== me || one.device !== here || one.n === null || one.at === null) return false;
    const at = Date.parse(one.at);
    return hasOfMine === null ? at > since && at < until : one.n > hasOfMine && at < until;
  }).length;
}
