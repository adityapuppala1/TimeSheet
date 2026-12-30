/** Buddy Chat: ordering and merging of messages, unread numbers, and what the lists say. */
import { describe, expect, it } from "vitest";
import { applyChanges, mergeBySeq, trimWindow } from "../../src/lib/buddy/merge";
import { afterReading, badgeText } from "../../src/lib/buddy/unread";
import { continues, hasRead, previewText, withinWindow } from "../../src/lib/buddy/format";
import { message, summary } from "./buddy-fixtures";

const seqs = (list: { seq: number }[]) => list.map((m) => m.seq);

describe("merging messages", () => {
  it("keeps them in order, whatever order they arrive in", () => {
    expect(seqs(mergeBySeq([message(2), message(5)], [message(4), message(1)]))).toEqual([1, 2, 4, 5]);
  });

  it("never lets an older version replace a newer one", () => {
    const edited = message(3, { html: "<p>new</p>", changeSeq: 9 });
    expect(mergeBySeq([edited], [message(3, { html: "<p>old</p>", changeSeq: 3 })])[0].html).toBe("<p>new</p>");
    expect(mergeBySeq([message(3)], [edited])[0].html).toBe("<p>new</p>");
  });

  it("adds what is new at the end, but not while the newest is not held", () => {
    const win = { messages: [message(1), message(2)], olderMore: false, newerMore: false };
    expect(seqs(applyChanges(win, [message(3)], 0).messages)).toEqual([1, 2, 3]);
    expect(seqs(applyChanges({ ...win, newerMore: true }, [message(9)], 0).messages)).toEqual([1, 2]);
  });

  it("leaves thread replies out of the chat", () => {
    const win = { messages: [message(1)], olderMore: false, newerMore: false };
    expect(seqs(applyChanges(win, [message(2, { threadSeq: 1 })], 0).messages)).toEqual([1]);
  });

  it("holds a limited number and remembers there is more", () => {
    const win = { messages: [1, 2, 3, 4].map((n) => message(n)), olderMore: false, newerMore: false };
    expect(trimWindow(win, "newest", 2)).toMatchObject({ olderMore: true, newerMore: false });
    expect(seqs(trimWindow(win, "oldest", 2).messages)).toEqual([1, 2]);
    expect(trimWindow(win, "oldest", 2).newerMore).toBe(true);
  });
});

describe("unread numbers", () => {
  it("writes 99+ from a hundred", () => {
    expect(badgeText(7)).toBe("7");
    expect(badgeText(100)).toBe("99+");
  });

  it("takes a read chat off the badge, and a muted one was never on it", () => {
    const list = [summary(1, { unread: 3 }), summary(2, { unread: 4, muted: true })];
    expect(afterReading(list, 3, 1)).toMatchObject({ badge: 0 });
    expect(afterReading(list, 3, 1).list[0].unread).toBe(0);
    expect(afterReading(list, 3, 2).badge).toBe(3);
  });
});

describe("what is said about messages", () => {
  it("groups one person's messages for five minutes", () => {
    const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 10, min)).toISOString();
    expect(continues(message(1, { sentAt: at(0) }), message(2, { sentAt: at(4) }))).toBe(true);
    expect(continues(message(1, { sentAt: at(0) }), message(2, { sentAt: at(6) }))).toBe(false);
    expect(continues(message(1, { sentAt: at(0) }), message(2, { sentAt: at(1), senderId: "u3" }))).toBe(false);
  });

  it("follows the edit and delete time limits", () => {
    const sent = "2026-01-05T10:00:00Z";
    const later = Date.parse(sent) + 2 * 3600_000;
    expect(withinWindow("HOUR", sent, later)).toBe(false);
    expect(withinWindow("DAY", sent, later)).toBe(true);
    expect(withinWindow("NEVER", sent, later)).toBe(false);
  });

  it("previews a chat with no message without failing", () => {
    expect(typeof previewText(summary(1), {}, "u1")).toBe("string");
  });
});

describe("who has read a message", () => {
  it("leaves out somebody who joined after it", () => {
    expect(hasRead({ lastReadSeq: 9 }, 5)).toBe(true);
    expect(hasRead({ lastReadSeq: 9, fromSeq: 4 }, 5)).toBe(true);
    expect(hasRead({ lastReadSeq: 9, fromSeq: 5 }, 5)).toBe(false);
    expect(hasRead({ lastReadSeq: 3, fromSeq: 0 }, 5)).toBe(false);
  });
});
