/** Every key and ciphertext of Buddy Chat (utils/buddy-crypto.ts, config/buddy-key-ring.ts). Generated keys and invented text only. */
import { createHmac, randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { buddyKeyRingProblem, parseBuddyKeyRing } from "../../src/config/buddy-key-ring.js";
import {
  BUDDY_SEARCH,
  BuddyKey,
  buddyMessageItem,
  buddySearchCode,
  buddySearchCodes,
  buddySearchPosition,
  buddySearchSeqs,
  buddyWordForms,
  buddyWords,
  buddyWrapVersion,
  mergeBuddySearchPositions,
  openBuddyText,
  openChatKey,
  openReportKey,
  openReportText,
  openWorkspaceKey,
  rewrapWorkspaceKey,
  sealBuddyText,
  sealChatKey,
  sealReportKey,
  sealReportText,
  sealWorkspaceKey
} from "../../src/utils/buddy-crypto.js";
import { deriveKey, openBytes, parseSealed } from "../../src/utils/sealed-bytes.js";

const [K1, K2, K3] = Array.from({ length: 3 }, () => randomBytes(32).toString("hex"));
const ring1 = parseBuddyKeyRing(`v1:${K1}`)!;
const ring12 = parseBuddyKeyRing(`v1:${K1},v2:${K2}`)!;
const ring2 = parseBuddyKeyRing(`v2:${K2}`)!;
const TEXT = "The quarterly numbers are ready";
const workspace = { orgId: "org-a", version: 1 };
const chat = { orgId: "org-a", chatId: 7 };
const message = { ...chat, item: buddyMessageItem(12, "m-1"), field: "body" };

function refusal(work: () => unknown) {
  try {
    work();
  } catch (error) {
    return error as Error & { code?: string; statusCode?: number; details?: unknown };
  }
  return null;
}
const codeOf = (work: () => unknown) => refusal(work)?.code ?? "allowed";

describe("the master key ring", () => {
  it.each([
    ["v1:", /entry 1 is not of the form/],
    [`v1:${K1},`, /entry 2 is empty/],
    [`v1:${K1},v1:${K2}`, /lists v1 twice/],
    [`v1:${K1},v2:${K1}`, /same key for v1 and v2/]
  ])("refuses a malformed ring without repeating it", (raw, expected) => {
    const problem = buddyKeyRingProblem(raw, undefined, { encryptionKey: K3 });
    expect(problem).toMatch(expected);
    expect(problem).toMatch(/^BUDDY_DATA_KEYS/);
    expect(problem).not.toContain(K1);
  });
  it("refuses a pin that is not in the ring", () => expect(buddyKeyRingProblem(`v1:${K1}`, 4, { encryptionKey: K3 })).toContain("BUDDY_DATA_KEY_ACTIVE=4"));
  it("refuses a key that is also the general key or an HR key", () => {
    expect(buddyKeyRingProblem(`v1:${K1},v2:${K2}`, undefined, { encryptionKey: K2.toUpperCase() })).toContain("BUDDY_DATA_KEYS v2 is the same key as ENCRYPTION_KEY");
    expect(buddyKeyRingProblem(`v1:${K1}`, undefined, { encryptionKey: K3, hrKeys: `v1:${K2},v5:${K1}` })).toContain("the same key as HR_DATA_KEYS v5");
  });
  it("accepts keys of its own, and none at all", () => {
    expect(buddyKeyRingProblem(`v1:${K1}`, undefined, { encryptionKey: K3, hrKeys: `v1:${K2}` })).toBeNull();
    expect(buddyKeyRingProblem("", undefined, { encryptionKey: K3 })).toBeNull();
    expect(parseBuddyKeyRing("  ")).toBeNull();
  });
});

describe("the key chain", () => {
  const key = BuddyKey.random();
  const stored = sealWorkspaceKey(key, workspace, ring1);
  const inUse = { version: 1, key };
  const chatKey = BuddyKey.random();
  const storedChat = sealChatKey(chatKey, chat, inUse);
  const body = sealBuddyText(TEXT, message, chatKey);

  it("opens from the master key down to the text", () => {
    const opened = { version: 1, key: openWorkspaceKey(stored, workspace, ring1) };
    expect(openBuddyText(body, message, openChatKey(storedChat, chat, opened))).toBe(TEXT);
  });

  it("opens nothing that was moved to another workspace, chat, message or field", () => {
    expect(codeOf(() => openWorkspaceKey(stored, { ...workspace, orgId: "org-b" }, ring1))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openWorkspaceKey(stored, { ...workspace, version: 2 }, ring1))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openChatKey(storedChat, { ...chat, chatId: 8 }, inUse))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openChatKey(storedChat, { ...chat, orgId: "org-b" }, inUse))).toBe("BUDDY_DECRYPT_FAILED");
    for (const other of [{ orgId: "org-b" }, { chatId: 8 }, { item: buddyMessageItem(13, "m-1") }, { item: buddyMessageItem(12, "m-2") }, { field: "title" }]) {
      expect(codeOf(() => openBuddyText(body, { ...message, ...other }, chatKey)), JSON.stringify(other)).toBe("BUDDY_DECRYPT_FAILED");
    }
  });

  it("opens nothing with another key", () => {
    expect(codeOf(() => openBuddyText(body, message, BuddyKey.random()))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openChatKey(storedChat, chat, { version: 1, key: BuddyKey.random() }))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openWorkspaceKey(stored, workspace, parseBuddyKeyRing(`v1:${K3}`)!))).toBe("BUDDY_DECRYPT_FAILED");
  });

  it("notices every single changed byte", () => {
    for (let at = 0; at < body.length; at += 1) {
      const changed = Buffer.from(body);
      changed[at] ^= 1;
      expect(codeOf(() => openBuddyText(changed, message, chatKey)), `byte ${at}`).toBe(at === 0 ? "BUDDY_CIPHER_MALFORMED" : "BUDDY_DECRYPT_FAILED");
    }
    expect(codeOf(() => openBuddyText(body.subarray(0, 20), message, chatKey))).toBe("BUDDY_CIPHER_MALFORMED");
    expect(codeOf(() => openBuddyText(body.subarray(0, -1), message, chatKey))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openWorkspaceKey("hello", workspace, ring1))).toBe("BUDDY_CIPHER_MALFORMED");
  });

  it("uses a different sub-key for every step", () => {
    const labels = ["timesphere-buddy-workspace-key-v1", "timesphere-buddy-chat-key-v1", "timesphere-buddy-content-v1", "timesphere-buddy-search-v1"];
    expect(new Set(labels.map((label) => BuddyKey.derive(chatKey, label).toString("hex"))).size).toBe(4);
    expect(labels.some((label) => BuddyKey.derive(chatKey, label).equals(BuddyKey.bytesOf(chatKey)))).toBe(false);
  });

  it("each step really uses its own label; another one would make stored chats unreadable", () => {
    const [master, wsKey, key] = [Buffer.alloc(32, 1), new BuddyKey(Buffer.alloc(32, 2)), new BuddyKey(Buffer.alloc(32, 3))];
    const ring = parseBuddyKeyRing(`v1:${master.toString("hex")}`, undefined)!;
    const opens = (stored: string, from: Buffer, label: string, place: string) => openBytes(deriveKey(from, label), parseSealed(stored)!, Buffer.from(place))?.toString("hex");
    expect(opens(sealWorkspaceKey(wsKey, workspace, ring), master, "timesphere-buddy-workspace-key-v1", "org-a|workspace|1|key")).toBe("02".repeat(32));
    expect(opens(sealChatKey(key, chat, { version: 1, key: wsKey }), Buffer.alloc(32, 2), "timesphere-buddy-chat-key-v1", "org-a|7|chat|key")).toBe("03".repeat(32));
    const blob = sealBuddyText(TEXT, message, key);
    const parts = { iv: blob.subarray(1, 13), tag: blob.subarray(13, 29), ciphertext: blob.subarray(29) };
    expect(openBytes(deriveKey(Buffer.alloc(32, 3), "timesphere-buddy-content-v1"), parts, Buffer.concat([Buffer.from("org-a|7|12.m-1|body"), Buffer.from([1])]))?.toString()).toBe(TEXT);
    const code = createHmac("sha256", deriveKey(Buffer.alloc(32, 3), "timesphere-buddy-search-v1")).update("ready").digest().subarray(0, 8);
    expect(buddySearchCode(key, "ready").equals(code)).toBe(true);
  });

  it("never writes the same thing twice", () => expect(sealBuddyText(TEXT, message, chatKey).equals(body)).toBe(false));

  it("takes text of any length and script", () => {
    for (const text of ["", "नमस्ते 👋🏽", "x".repeat(8000)]) expect(openBuddyText(new Uint8Array(sealBuddyText(text, message, chatKey)), message, chatKey)).toBe(text);
  });

  it("refuses a place that could be read as another one", () => {
    for (const bad of [{ item: "" }, { item: "12|x" }, { orgId: "a|b" }]) expect(refusal(() => sealBuddyText(TEXT, { ...message, ...bad }, chatKey))).not.toBeNull();
  });
});

describe("replacing the master key", () => {
  const key = BuddyKey.random();
  const old = sealWorkspaceKey(key, workspace, ring1);

  it("moves the workspace key, and what it opens stays readable without the old master key", () => {
    const chatKey = BuddyKey.random();
    const storedChat = sealChatKey(chatKey, chat, { version: 1, key });
    const body = sealBuddyText(TEXT, message, chatKey);
    const moved = rewrapWorkspaceKey(old, workspace, ring12);
    expect([buddyWrapVersion(old), buddyWrapVersion(moved)]).toEqual([1, 2]);
    const opened = { version: 1, key: openWorkspaceKey(moved, workspace, ring2) };
    expect(openBuddyText(body, message, openChatKey(storedChat, chat, opened))).toBe(TEXT);
    expect(codeOf(() => openWorkspaceKey(old, workspace, ring2))).toBe("BUDDY_KEY_VERSION_UNKNOWN");
  });
  it("leaves a key that is there already, and never goes back to an older one", () => {
    const moved = rewrapWorkspaceKey(old, workspace, ring12);
    expect(rewrapWorkspaceKey(moved, workspace, ring12)).toBe(moved);
    expect(codeOf(() => rewrapWorkspaceKey(moved, workspace, parseBuddyKeyRing(`v1:${K1},v2:${K2}`, 1)!))).toBe("BUDDY_REKEY_DOWNGRADE");
  });
  it("does not call a key fine that this server can't open", () => expect(codeOf(() => rewrapWorkspaceKey(old, workspace, parseBuddyKeyRing(`v1:${K3}`)!))).toBe("BUDDY_DECRYPT_FAILED"));
});

describe("nothing leaks", () => {
  it("keys and the ring print as names", () => {
    const key = BuddyKey.random();
    const hex = BuddyKey.bytesOf(key).toString("hex");
    for (const shown of [String(key), JSON.stringify({ key }), inspect(key, { showHidden: true, depth: 9 }), inspect({ key })]) {
      expect(shown).toContain("BuddyKey{hidden}");
      expect(shown).not.toContain(hex.slice(0, 12));
    }
    expect(Object.keys(key)).toEqual([]);
    expect(inspect({ ring12 }, { showHidden: true, depth: 9 })).toContain("BuddyKeyRing{active:v2, versions:[1,2]}");
    expect(JSON.stringify(ring12)).not.toContain(K1.slice(0, 12));
  });
  it("a refusal names neither text, ciphertext nor keys", () => {
    const chatKey = BuddyKey.random();
    const body = sealBuddyText(TEXT, message, chatKey);
    const stored = sealWorkspaceKey(chatKey, workspace, ring1);
    const errors = [
      refusal(() => openBuddyText(body, { ...message, chatId: 9 }, chatKey)),
      refusal(() => openBuddyText(Buffer.from(TEXT), message, chatKey)),
      refusal(() => openWorkspaceKey(stored, workspace, ring2)),
      refusal(() => openWorkspaceKey(stored, workspace, parseBuddyKeyRing(`v1:${K3}`)!)),
      refusal(() => openWorkspaceKey(TEXT, workspace, ring1))
    ];
    for (const error of errors) {
      const all = inspect(error, { depth: 9 }) + JSON.stringify(error);
      for (const secret of [TEXT, "quarterly", stored.slice(3, 20), body.toString("base64").slice(0, 20), body.toString("hex").slice(0, 20), K1, K3]) expect(all).not.toContain(secret);
    }
  });
});

describe("search codes", () => {
  const key = BuddyKey.random();
  const hex = (code: Buffer) => code.toString("hex");

  it("counts equal spellings and capitals as one word", () => {
    expect(buddyWords("Straße, STRASSE! café CAFE\u0301 v2")).toEqual(["straße", "strasse", "café", "v2"]);
    expect(buddyWords("ＡＢＣ abc")).toEqual(["abc"]);
    expect(buddyWords(" ... ")).toEqual([]);
  });
  it("finds a word by its beginnings, from two to eight letters, and as a whole", () => {
    expect(buddyWordForms("invoice")).toEqual(["invoice", "in", "inv", "invo", "invoi", "invoic"]);
    expect(buddyWordForms("a")).toEqual(["a"]);
    expect(buddyWordForms("internationally").map((f) => f.length)).toEqual([15, 2, 3, 4, 5, 6, 7, 8]);
  });
  /** Would somebody who types `typed` find a message with `written`? */
  const finds = (typed: string, written: string) => {
    const words = buddyWords(typed);
    return words.length === 1 && buddyWords(written).flatMap(buddyWordForms).includes(words[0]);
  };
  it.each([
    ["\u0390", "\u0399\u0308\u0301"],
    ["\u01F0", "J\u030C"],
    ["\u1E96", "H\u0331"]
  ])("%s has no capital of its own, and still meets its capital form", (small, capital) => {
    expect(small.toUpperCase()).toBe(capital);
    expect(buddyWords(`a${small}b`)).toEqual(buddyWords(`A${capital}B`));
  });
  it("a Greek word meets a longer one, although sigma is written differently at its end", () => {
    expect(finds("ΟΔΟΣ", "ΟΔΟΣΗΜΑ")).toBe(true);
    expect(finds("οδος", "ΟΔΟΣΗΜΑ")).toBe(true);
    expect(finds("ΟΔΟΣ", "οδοσήμανση")).toBe(true);
    expect(finds("ΟΔΟΣ", "ΟΔΗΓΟΣ")).toBe(false);
  });
  it.each([
    ["Malayalam", "എന്\u200Dറെ", "എന്"],
    ["Hindi", "क्\u200Dषमा", "क्षमा"],
    ["Hindi, kept apart", "श्री\u200Cमान", "श्री"],
    ["Tamil", "க்\u200Cஷமை", "க்ஷமை"]
  ])("%s: an invisible joining mark does not cut a word in two", (_, word, beginning) => {
    expect(buddyWords(word)).toEqual([word.replace(/[\u200C\u200D]/gu, "").normalize("NFKC")]);
    expect(buddyWords(`${word}, ${word}`)).toHaveLength(1);
    expect(buddyWords(beginning)).toHaveLength(1);
  });
  it.each([
    ["Hindi", "धन्यवाद", "धन्य"],
    ["Tamil", "வணக்கம்", "வண"],
    ["Malayalam", "നമസ്കാരം", "നമ"]
  ])("%s: a word is found by its beginning and whole, with and without joining marks", (_, word, beginning) => {
    expect([finds(word, word), finds(beginning, word), finds(`${word}\u200D`, word), finds(word, `${word}\u200C`)]).toEqual([true, true, true, true]);
  });
  it.each([["\u0D7A", "\u0D23\u0D4D\u200D"], ["\u0D7B", "\u0D28\u0D4D\u200D"], ["\u0D7C", "\u0D30\u0D4D\u200D"], ["\u0D7D", "\u0D32\u0D4D\u200D"], ["\u0D7E", "\u0D33\u0D4D\u200D"], ["\u0D7F", "\u0D15\u0D4D\u200D"]])("Malayalam: the final letter %s is found in both spellings", (one, older) => {
    const [a, b] = [`അവ${one}`, `അവ${older}`];
    expect([finds(a, b), finds(b, a)]).toEqual([true, true]);
  });
  it("never cuts inside a letter", () => {
    const word = "नमस्ते";
    const letters = [...new Intl.Segmenter("und", { granularity: "grapheme" }).segment(word)].map((s) => s.segment);
    const beginnings = letters.map((_, i) => letters.slice(0, i + 1).join(""));
    for (const form of buddyWordForms(word)) expect(beginnings).toContain(form);
  });
  it("is eight bytes, the same in one chat and different in another", () => {
    expect(buddySearchCode(key, "invoice")).toHaveLength(8);
    expect(hex(buddySearchCode(key, "invoice"))).toBe(hex(buddySearchCode(key, "invoice")));
    expect(hex(buddySearchCode(key, "invoice"))).not.toBe(hex(buddySearchCode(BuddyKey.random(), "invoice")));
  });
  it("a typed beginning meets the code stored for the message", () => {
    const stored = buddySearchCodes(key, "Invoice for the invoice team").map(hex);
    expect(new Set(stored).size).toBe(stored.length);
    expect(stored).toContain(hex(buddySearchCode(key, "invo")));
    expect(stored).not.toContain(hex(buddySearchCode(key, "nvoice")));
  });
  it("keeps the place of a message in two bytes, across the edge of a block", () => {
    for (const seq of [1, 1023, 1024, 1025, 100_000]) {
      const { block, position } = buddySearchPosition(seq);
      expect(position).toHaveLength(2);
      expect(buddySearchSeqs(block, position)).toEqual([seq]);
    }
    const several = Buffer.concat([1030, 1025, 1030].map((seq) => buddySearchPosition(seq).position));
    expect(buddySearchSeqs(1, several)).toEqual([1030, 1025]);
  });
  it("merges without duplicates, so a full block never grows", () => {
    const at = (...seqs: number[]) => Buffer.concat(seqs.map((seq) => buddySearchPosition(seq).position));
    expect(mergeBuddySearchPositions(at(1030, 1025), at(1025, 1024)).equals(at(1024, 1025, 1030))).toBe(true);
    expect(mergeBuddySearchPositions(Buffer.alloc(0), Buffer.alloc(0))).toHaveLength(0);
    const full = at(...Array.from({ length: BUDDY_SEARCH.block }, (_, i) => i));
    expect(mergeBuddySearchPositions(full, at(5, 1023)).equals(full)).toBe(true);
    // Half a place at the end is not a place, and one outside the block is not of this table.
    expect(mergeBuddySearchPositions(at(7), at(9).subarray(0, 1)).equals(at(7))).toBe(true);
    expect(codeOf(() => mergeBuddySearchPositions(at(7), Buffer.from([0, 4])))).toBe("BUDDY_CIPHER_MALFORMED");
  });
});

describe("the key and texts of a report", () => {
  const workspace = { version: 1, key: BuddyKey.random() };
  const ref = { orgId: "org-1", reportId: "r-1" };
  const key = BuddyKey.random();
  const wrapped = sealReportKey(key, ref, workspace);

  it("open at their own place only: not in another report, workspace, or under the key of a chat", () => {
    expect(BuddyKey.bytesOf(openReportKey(wrapped, ref, workspace)).equals(BuddyKey.bytesOf(key))).toBe(true);
    for (const other of [{ ...ref, reportId: "r-2" }, { ...ref, orgId: "org-2" }]) expect(codeOf(() => openReportKey(wrapped, other, workspace))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openReportKey(wrapped, ref, { version: 1, key: BuddyKey.random() }))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openChatKey(wrapped, { orgId: "org-1", chatId: 1 }, workspace))).toBe("BUDDY_DECRYPT_FAILED");
    const text = sealReportText("What was written", ref, "copy.0", key);
    expect(text.toString("latin1")).not.toContain("written");
    expect(openReportText(text, ref, "copy.0", key)).toBe("What was written");
    expect(codeOf(() => openReportText(text, ref, "copy.1", key))).toBe("BUDDY_DECRYPT_FAILED");
    expect(codeOf(() => openReportText(text, { ...ref, reportId: "r-2" }, "copy.0", key))).toBe("BUDDY_DECRYPT_FAILED");
  });
});
