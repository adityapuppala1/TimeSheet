/** Stickers: the list, what may be sent, and how one is stored with its name as text. */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BUDDY_STICKER_IDS, BUDDY_STICKERS, buddySendSchema, buddyStickerName, isBuddySticker } from "@timesheet/shared";
import { buddyPlainText, cleanBuddyHtml } from "../../src/services/buddy/body.js";
import { splitFileNotes, withFileNotes, withSticker } from "../../src/services/buddy/files/trailer.js";

const body = (over: object) => ({ clientId: randomUUID(), html: "", ...over });

describe("the list", () => {
  it("has 12 to 16, each with a name of its own that says what it means", () => {
    expect(BUDDY_STICKERS.length).toBeGreaterThanOrEqual(12);
    expect(BUDDY_STICKERS.length).toBeLessThanOrEqual(16);
    expect(new Set(BUDDY_STICKERS.map((s) => s.name)).size).toBe(BUDDY_STICKERS.length);
    for (const id of BUDDY_STICKER_IDS) expect(buddyStickerName(id), id).toMatch(/^[A-Z][A-Za-z ]+$/);
  });
  it("knows only its own", () => {
    for (const other of ["", "smile", "THANK-YOU", "constructor", "../thank-you"]) expect(isBuddySticker(other), other).toBe(false);
  });
});

describe("what may be sent", () => {
  it("one of the list, by itself", () => {
    for (const sticker of BUDDY_STICKER_IDS) expect(buddySendSchema.safeParse(body({ sticker })).success, sticker).toBe(true);
    for (const wrong of [{ sticker: "smile" }, { sticker: "" }, { sticker: "yes", html: "<p>Hi</p>" }, { sticker: "yes", files: [randomUUID()] }, { sticker: ["yes"] }]) expect(buddySendSchema.safeParse(body(wrong)).success, JSON.stringify(wrong)).toBe(false);
  });
  it("as an answer or in a thread too", () => {
    expect(buddySendSchema.safeParse(body({ sticker: "yes", replyToSeq: 3 })).success).toBe(true);
    expect(buddySendSchema.safeParse(body({ sticker: "yes", threadSeq: 3 })).success).toBe(true);
  });
});

describe("how it is stored", () => {
  it("with its name as text, so that search, reports and downloads need to know nothing of stickers", () => {
    for (const id of BUDDY_STICKER_IDS) {
      const { html, files, sticker } = splitFileNotes(withSticker(id));
      expect([sticker, files, buddyPlainText(html, 100)]).toEqual([id, [], `Sticker: ${buddyStickerName(id)}`]);
    }
  });
  it("one that is no longer on the list stays readable as its text", () => {
    expect(splitFileNotes("<p>Sticker: Old one</p><!--sticker:old-one-->")).toEqual({ html: "<p>Sticker: Old one</p>", files: [] });
  });
  it("nobody can write the mark themselves, in a text or in a file's name", () => {
    expect(JSON.stringify(cleanBuddyHtml("<p>Hi</p><!--sticker:yes-->"))).not.toContain("sticker");
    const named = withFileNotes("<p>Hi</p>", [{ kind: "PICTURE", name: "<!--sticker:yes-->" }]);
    expect(splitFileNotes(named)).toEqual({ html: "<p>Hi</p>", files: [{ kind: "PICTURE", name: "<!--sticker:yes-->" }] });
  });
});
