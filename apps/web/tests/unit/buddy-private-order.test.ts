/** Private chat: what is missing, what came twice, and in which order it stands (lib/buddy/private/order.ts). */
import { describe, expect, it } from "vitest";
import { linesOf, notReceived, placeOf } from "../../src/lib/buddy/private/order";
import type { InRow, KeptMessage } from "../../src/lib/buddy/private/rows";
import { unreadIn } from "../../src/lib/buddy/private/unread";

const T = "2026-12-30T10:00:00.000Z";
const later = (minutes: number) => new Date(Date.parse(T) + minutes * 60_000).toISOString();
/** Message `n` of one device. Its hash is `h<n>`. */
const place = (row: InRow | undefined, n: number, over: object = {}) => placeOf(row, "ben", "here", { from: "ben", fromDevice: "phone", n, prev: n > 1 ? `h${n - 1}` : null, at: T, seen: {}, ...over }, `h${n}`, T);
const after = (...ns: number[]) => ns.reduce<InRow | undefined>((row, n) => place(row, n).row, undefined)!;
const kept = (n: number | null, over: Partial<KeptMessage> = {}): KeptMessage => ({ is: "TEXT", other: "ben", from: "ben", device: "phone", id: `m${n}`, n, text: `${n}`, replyTo: null, at: T, seq: n ?? 0, sentAt: T, got: n ?? 0, sealed: null, ...over });
const shown = (messages: KeptMessage[], row: InRow) => linesOf(messages, [row]).map((one) => (one.line === "MESSAGE" ? one.message.text : one.line === "MISSING" ? "?" : "earlier"));

describe("counting", () => {
  it("one after the other: nothing is missing", () => {
    expect(after(1, 2, 3)).toMatchObject({ n: 3, hash: "h3", gaps: [], broken: [] });
  });
  it("the first message here is not the sender's first: one line says that there are earlier ones", () => {
    const row = after(7);
    expect(row.gaps).toEqual([{ from: 1, to: 6, next: "h6", before: true }]);
    expect(shown([kept(7)], row)).toEqual(["earlier", "7"]);
    // But they may still come.
    const late = place(row, 3);
    expect(late).toMatchObject({ is: "LATE", row: { gaps: [{ from: 1, to: 2, next: "h2", before: true }, { from: 4, to: 6, next: "h6" }] } });
    // This device was there when number 3 came, so 4 to 6 are missing.
    expect(shown([kept(3), kept(7)], late.row)).toEqual(["earlier", "3", "?", "7"]);
    // Nothing but a DELETE came: it is said all the same.
    expect(shown([], after(7))).toEqual(["earlier"]);
    expect(shown([kept(1), kept(2)], after(1, 2))).toEqual(["1", "2"]);
  });
  it("what the sender gave up is not missing, and everything beside it is", () => {
    const row = place(after(1), 5, { gaveUp: [2, 4] }).row;
    expect(shown([kept(1), kept(5)], row)).toEqual(["1", "?", "5"]);
    expect(shown([kept(1), kept(5)], place(after(1), 5, { gaveUp: [2, 3, 4] }).row)).toEqual(["1", "5"]);
    // Of the very first ones as well, and a later message can say it.
    expect(shown([kept(3)], place(undefined, 3, { gaveUp: [1, 2] }).row)).toEqual(["3"]);
    expect(shown([kept(1), kept(3), kept(4)], place(after(1, 3), 4, { gaveUp: [2] }).row)).toEqual(["1", "3", "4"]);
  });
  it("a gap, filled from the middle, the end and the start", () => {
    let row = after(1, 6);
    expect(row.gaps).toEqual([{ from: 2, to: 5, next: "h5" }]);
    for (const [n, gaps] of [[3, [[2, 2], [4, 5]]], [5, [[2, 2], [4, 4]]], [2, [[4, 4]]], [4, []]] as const) {
      const placed = place(row, n);
      expect([placed.is, placed.row.gaps.map((gap) => [gap.from, gap.to])]).toEqual(["LATE", gaps]);
      row = placed.row;
    }
    expect(row).toMatchObject({ n: 6, hash: "h6", broken: [] });
  });
  it("a number that was here is known, whatever is in it, and with it what had it", () => {
    for (const n of [1, 2, 3]) expect(place(after(1, 2, 3), n, { prev: "x" }).is).toBe("KNOWN");
    expect(place(after(1, 2, 3), 3).hash).toBe("h3");
    // One without a line of its own is remembered by the row.
    const row = place(place(after(1), 2, { kind: "SESSION" }).row, 3).row;
    expect([place(row, 2).hash, place(row, 1).hash]).toEqual(["h2", undefined]);
  });
  it("the one before is another one than it says: said once, and for a late one as well", () => {
    expect(place(after(1), 2, { prev: "other" }).row.broken).toEqual([2]);
    const late = placeOf(after(1, 3), "ben", "here", { from: "ben", fromDevice: "phone", n: 2, prev: "h1", at: T, seen: {} }, "not what 3 named", T);
    expect(late).toMatchObject({ is: "LATE", row: { gaps: [], broken: [3] } });
    expect(shown([kept(1), kept(2), kept(3)], late.row)).toEqual(["1", "2", "?", "3"]);
  });
  it("a sender with endless holes doesn't fill the store", () => {
    let row = after(1);
    for (let n = 3; n < 1000; n += 2) row = place(row, n).row;
    expect(row.gaps.length).toBe(100);
    // Those that were let go are one line, and not forgotten.
    expect(row.letGo).toBe(799);
    expect(shown([kept(1), kept(799)], row).slice(0, 3)).toEqual(["1", "?", "799"]);
  });
});

describe("as it is shown", () => {
  it("the server's order between devices, their own within one", () => {
    const [a, b, c] = [kept(1, { seq: 5 }), kept(2, { seq: 1 }), kept(1, { seq: 3, device: "laptop", text: "L" })];
    const lines = linesOf([a, b, c], []);
    expect(lines.map((one) => one.line === "MESSAGE" && [one.message.text, one.moved])).toEqual([["1", true], ["L", false], ["2", true]]);
  });
  it("a message says what its writer had: the server can't put it above that, nor can it seem to answer what crossed", () => {
    const mine = (n: number, seq: number, seen: Record<string, number>) => kept(n, { from: "asha", device: "here", text: `mine ${n}`, seq, seen });
    const marks = (messages: KeptMessage[]) => linesOf(messages, []).map((one) => one.line === "MESSAGE" && [one.message.text, one.moved, one.crossed]);
    // Ben wrote 1, I answered it, Ben wrote 2 with my answer before him.
    const honest = [kept(1, { seq: 1, seen: {} }), mine(1, 2, { phone: 1 }), kept(2, { seq: 3, seen: { here: 1 } })];
    expect(marks(honest)).toEqual([["1", false, false], ["mine 1", false, false], ["2", false, false]]);
    // The server says that Ben's first one came after my answer to it.
    expect(marks([{ ...honest[0], seq: 2 }, { ...honest[1], seq: 1 }, honest[2]])).toEqual([["mine 1", true, false], ["1", false, true], ["2", false, false]]);
    // Both wrote at the same time.
    expect(marks([kept(1, { seq: 1, seen: {} }), mine(1, 2, {})])).toEqual([["1", false, false], ["mine 1", false, true]]);
  });
  it("missing before a message, and at the end when what came after has no text", () => {
    expect(shown([kept(1), kept(4)], after(1, 4))).toEqual(["1", "?", "4"]);
    // Number 3 was a DELETE.
    expect(shown([kept(1)], after(1, 3))).toEqual(["1", "?"]);
  });
  it("both times when the clocks differ by more than five minutes", () => {
    const clocks = (at: string) => linesOf([kept(1, { at })], [])[0];
    expect([clocks(later(4)), clocks(later(-6)), clocks(later(6))].map((one) => "clocks" in one && one.clocks)).toEqual([false, true, true]);
  });
});

describe("what the other one has", () => {
  const mine = [1, 2, 3].map((n) => kept(n, { from: "asha", device: "here", at: later(n) }));
  const said = (hasOfMine: number | null, at: string): InRow => ({ ...after(1), hasOfMine, since: later(-60), at });
  it("counts what their last message doesn't name, but not what may have crossed", () => {
    expect(notReceived(mine, [said(1, later(30))], "asha", "here")).toBe(2);
    expect(notReceived(mine, [said(1, later(3))], "asha", "here")).toBe(0);
    expect(notReceived(mine, [said(3, later(30))], "asha", "here")).toBe(0);
    expect(notReceived(mine, [], "asha", "here")).toBe(0);
  });
  it("by the device that wrote last, and not for another device of one's own", () => {
    expect(notReceived(mine, [said(1, later(30)), { ...said(3, later(40)), device: "laptop" }], "asha", "here")).toBe(0);
    expect(notReceived(mine, [said(1, later(30))], "asha", "other")).toBe(0);
  });
  it("a device that names none: only what was written after it was there", () => {
    expect(notReceived(mine, [said(null, later(30))], "asha", "here")).toBe(3);
    expect(notReceived(mine, [{ ...said(null, later(30)), since: later(2) }], "asha", "here")).toBe(0);
  });
});

it("unread: texts of the other one since the last look", () => {
  const all = [kept(1), kept(2), kept(3, { is: "DELETED" }), kept(4, { from: "asha" }), kept(5, { is: "LOST" })];
  expect([unreadIn(all, "asha", 0), unreadIn(all, "asha", 1), unreadIn(all, "asha", 9)]).toEqual([2, 1, 0]);
});
