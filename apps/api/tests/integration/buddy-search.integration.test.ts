/** Searching over HTTP (services/buddy/search/find.ts): what is found, in which languages, and above all what is not. Invented people only. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuddySearchHit } from "@timesheet/shared";
import { eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { ask, fill, found, search, withOldWordsLeft, writeMany } from "../helpers/buddy-search-world.js";
import { call, closeWorld, contact, denyRole, direct, freshChats, group, ids, inOrg, openWorld, putInPlan, sent, setAccount, settings, tenant } from "../helpers/buddy-world.js";

beforeAll(openWorld);
beforeEach(freshChats);
afterAll(closeWorld);

const marked = (hit: BuddySearchHit) => hit.parts.filter((p) => p.found).map((p) => p.text);
/** Before the table is filled and after: the answer must be the same. */
const both = async (check: () => Promise<void>) => {
  await check();
  await fill();
  expect(await tenant.buddySearchWord.count()).toBeGreaterThan(0);
  await check();
};

describe("what is found", () => {
  it.each([
    ["English", "The Quarterly report is ready", "quarterly REPORT", ["Quarterly", "report"]],
    ["the beginning of a word", "Project meeting moved", "proj meet", ["Project", "meeting"]],
    ["Hindi", "कल की बैठक में परियोजना देखेंगे", "परियोजना", ["परियोजना"]],
    ["the beginning of a Hindi word", "कल की बैठक में परियोजना देखेंगे", "परि", ["परियोजना"]],
    ["Tamil", "நாளை கூட்டம் காலை பத்து மணிக்கு", "கூட்டம்", ["கூட்டம்"]],
    ["the beginning of a Tamil word", "நாளை கூட்டம் காலை பத்து மணிக்கு", "கூட்", ["கூட்டம்"]],
    ["Malayalam", "നാളെ യോഗം രാവിലെ പത്തിന്", "യോഗം", ["യോഗം"]],
    ["a Malayalam word with another word", "നാളെ യോഗം രാവിലെ പത്തിന്", "രാവി നാളെ", ["നാളെ", "രാവിലെ"]],
    ["accents written in two ways", "Meet at the caf\u00e9", "cafe\u0301", ["caf\u00e9"]],
    ["numbers", "Invoice 40312 is paid", "40312", ["40312"]],
    ["one letter, as a whole word", "Take plan B today", "b", ["B"]]
  ])("%s", async (_name, text, words, expected) => {
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, text);
    await sent("ben", chatId, "Something else entirely");
    await both(async () => {
      const { hits, incomplete, cursor } = await search("ben", words);
      expect(hits.map((h) => [h.chatId, h.seq, marked(h), h.parts.map((p) => p.text).join("")])).toEqual([[chatId, seq, expected, text]]);
      expect([incomplete, cursor]).toEqual([false, null]);
    });
  });
  it("only messages with all the words, and never the middle of a word", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "blue house");
    await sent("ana", chatId, "blue boat");
    await both(async () => {
      expect(await found("ben", "blue boat")).toEqual(["blue boat"]);
      expect(await found("ben", "ouse")).toEqual([]);
      expect(await found("ben", "b")).toEqual([]);
      expect(await found("ben", "blue")).toEqual(["blue boat", "blue house"]);
    });
  });
  it("long words by their whole beginning, not only by the letters that are in the table", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "internationalisation");
    await sent("ana", chatId, "internationaltrade");
    await both(async () => expect(await found("ben", "internationalis")).toEqual(["internationalisation"]));
  });
  it("text comes as pieces of plain text, never as HTML", async () => {
    const chatId = await group("ana", ["ben"]);
    await call("ana", "post", `/chats/${chatId}/messages`, { clientId: randomUUID(), html: "<p>Use &lt;script&gt;alert(1)&lt;/script&gt; <strong>never</strong></p>" }).expect(201);
    const [hit] = (await search("ben", "never")).hits;
    expect(hit.parts).toEqual([{ text: "Use <script>alert(1)</script> ", found: false }, { text: "never", found: true }]);
  });
  it("newest first over all chats, by pages, each hit once", async () => {
    const chats = [await group("ana", ["ben"]), await direct("ana", "ben"), await group("ben", ["ana", "cara"])];
    const start = Date.now() - 3_600_000;
    for (const [c, chatId] of chats.entries()) await writeMany(chatId, ids.ana, Array.from({ length: 21 }, (_, i) => (i % 2 === 0 ? `lamp ${c}-${i}` : "nothing here")), (i) => new Date(start + i * 3_000 + c * 1_000));
    // Three with the very same time.
    await tenant.buddyMessage.updateMany({ where: { sentAt: { gte: new Date(start + 30_000), lt: new Date(start + 33_000) } }, data: { sentAt: new Date(start + 30_000) } });
    await both(async () => {
      const seen: BuddySearchHit[] = [];
      let cursor: string | null | undefined;
      for (let page = 0; cursor !== null && page < 9; page++) {
        const answer = await search("ben", { text: "lamp", limit: 10, ...(cursor ? { cursor } : {}) });
        seen.push(...answer.hits);
        for (const hit of answer.hits) expect(answer.chats.map((c) => c.id)).toContain(hit.chatId);
        expect(answer.people.map((p) => p.id)).toContain(ids.ana);
        cursor = answer.cursor;
      }
      expect(new Set(seen.map((h) => `${h.chatId}.${h.seq}`)).size).toBe(33);
      expect(seen).toHaveLength(33);
      const times = seen.map((h) => Date.parse(h.sentAt));
      expect(times).toEqual([...times].sort((a, b) => b - a));
    });
  });
  it("by person, day, link and chat", async () => {
    const [one, two] = [await group("ana", ["ben"]), await group("ana", ["ben"])];
    const day = (n: number) => new Date(Date.UTC(2026, 10, n, 12));
    await writeMany(one, ids.ana, ["tea 1", "tea 2", "tea 3"], (i) => day(1 + i));
    await writeMany(two, ids.ben, ["tea 4"], () => day(4));
    await sent("ana", two, 'tea at <a href="https://example.com/x">the place</a>');
    await both(async () => {
      expect(await found("ben", { text: "tea", personId: ids.ben })).toEqual(["tea 4"]);
      expect(await found("ben", { text: "tea", from: day(2).toISOString(), to: day(4).toISOString() })).toEqual(["tea 3", "tea 2"]);
      expect(await found("ben", { text: "tea", chatId: one })).toEqual(["tea 3", "tea 2", "tea 1"]);
      expect((await search("ben", { text: "tea", hasLink: true })).hits.map((h) => [h.chatId, h.hasLink])).toEqual([[two, true]]);
    });
  });
  it("a reply in a thread says where it stands", async () => {
    const chatId = await group("ana", ["ben"]);
    const root = await sent("ana", chatId, "Where do we eat");
    await sent("ben", chatId, "At the harbour", { threadSeq: root.seq });
    await both(async () => expect((await search("ana", "harbour")).hits[0].threadSeq).toBe(root.seq));
  });
});

describe("what is never found", () => {
  it("anything of a chat somebody is not in, also for a super admin, and asking for that chat is 404", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "Confidential bonus");
    await both(async () => {
      for (const who of ["zed", "sup"] as const) {
        expect(await search(who, "bonus")).toEqual({ hits: [], chats: [], people: [], cursor: null, incomplete: false });
        expect((await ask(who, { text: "bonus", chatId })).body).toEqual({ message: "This chat was not found.", code: "BUDDY_NOT_FOUND" });
        expect((await ask(who, { text: "bonus", personId: ids.ana })).body.hits).toEqual([]);
      }
    });
  });
  it("what was written before somebody joined", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "Old salary list");
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.cara] }).expect(200);
    await sent("ana", chatId, "New salary list");
    await both(async () => expect(await found("cara", "salary")).toEqual(["New salary list"]));
  });
  it.each(["removed", "leaves"])("for somebody who %s: what came later, and texts that were edited later, with the old words or the new ones", async (how) => {
    const chatId = await group("ana", ["ben", "cara"]);
    const [kept, edited, deleted] = [await sent("ana", chatId, "garden one"), await sent("ana", chatId, "garden two"), await sent("ana", chatId, "garden three")];
    if (how === "removed") await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    else await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    await call("ana", "patch", `/chats/${chatId}/messages/${edited.seq}`, { html: "<p>garden secret</p>" }).expect(200);
    await call("ana", "delete", `/chats/${chatId}/messages/${deleted.seq}`).expect(200);
    await sent("ana", chatId, "garden later");
    await call("ana", "patch", `/chats/${chatId}`, { name: "New name" }).expect(200);
    await both(async () => {
      const answer = await search("ben", "garden");
      expect(answer.hits.map((h) => h.seq)).toEqual([kept.seq]);
      expect(answer.chats).toEqual([{ id: chatId, kind: "GROUP", name: "Lunch club", otherId: null, left: true, pictureId: null }]);
      for (const text of ["secret", "later", "two", "three"]) expect(await found("ben", text), text).toEqual([]);
      expect(await found("ana", "garden")).toEqual(["garden later", "garden secret", "garden one"]);
      expect(await found("ben", { text: "garden", chatId })).toEqual(["garden one"]);
    });
  });
  it("messages of somebody they blocked, in groups; the direct chat stays theirs to read", async () => {
    const [team, pair] = [await group("ana", ["ben", "cara"]), await direct("ana", "ben")];
    await sent("ana", team, "window group");
    await sent("cara", team, "window cara");
    await sent("ana", pair, "window direct");
    await contact("ben", "ana", "BLOCK").expect(200);
    await both(async () => {
      expect(await found("ben", "window")).toEqual(["window direct", "window cara"]);
      expect(await found("ana", "window")).toHaveLength(3);
    });
  });
  it("deleted messages and old words, at once, and the text of an erased person", async () => {
    const chatId = await group("ana", ["ben"]);
    const [gone, changed] = [await sent("ana", chatId, "candle gone"), await sent("ana", chatId, "candle before")];
    await sent("ana", chatId, "candle erased");
    await fill();
    await call("ana", "delete", `/chats/${chatId}/messages/${gone.seq}`).expect(200);
    await call("ana", "patch", `/chats/${chatId}/messages/${changed.seq}`, { html: "<p>candle after</p>" }).expect(200);
    expect(await found("ben", "gone")).toEqual([]);
    expect(await found("ben", "before")).toEqual([]);
    // The new word is not in the table yet: it says so, and a run puts it right.
    expect(await search("ben", "after")).toMatchObject({ hits: [], incomplete: true });
    await fill();
    expect(await search("ben", "after")).toMatchObject({ hits: [{ seq: changed.seq }], incomplete: false });
    await inOrg(() => tenant.$transaction((tx) => eraseBuddyTx(tx, ids.ana, new Date())));
    expect(await found("ben", "candle")).toEqual([]);
  });
  it("system lines", async () => {
    const chatId = await group("ana", ["ben"], { name: "Umbrella" });
    await sent("ana", chatId, "Hello");
    await both(async () => expect(await found("ben", "umbrella")).toEqual([]));
  });
});

describe("what a message used to say", () => {
  /** Twenty hits, a full page, and below them one message of Ana that said `secret` before. Everything of the answer that could tell. */
  async function answer(secret: string, change: (chatId: number, seq: number) => Promise<unknown>, over: object = {}) {
    await freshChats();
    const chatId = await group("ana", ["ben", "cara"]);
    const { seq } = await sent("ana", chatId, secret);
    await writeMany(chatId, ids.ana, Array.from({ length: 20 }, () => "redundancy"));
    await fill();
    await withOldWordsLeft(chatId, () => change(chatId, seq));
    const first = await search("ben", { text: "redundancy", limit: 20, chatId, ...over });
    return { hits: first.hits.length, cursor: first.cursor === null, incomplete: first.incomplete };
  }
  const HAD = "the redundancy list";
  const HAD_NOT = "the lunch menu";
  const edit = (chatId: number, seq: number) => call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: "<p>nothing special</p>" }).expect(200);
  it.each<[string, (chatId: number, seq: number) => Promise<unknown>]>([
    ["deleted", (chatId, seq) => call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200)],
    ["edited", edit],
    ["edited after the one who searches left", async (chatId, seq) => {
      await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
      await edit(chatId, seq);
    }],
    ["deleted after they left", async (chatId, seq) => {
      await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
      await call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200);
    }]
  ])("a full page has the same answer whether a message that was %s held the word or not", async (_name, change) => {
    const [had, hadNot] = [await answer(HAD, change), await answer(HAD_NOT, change)];
    expect(had).toEqual(hadNot);
    expect(had).toMatchObject({ hits: 20, cursor: true });
  });
  it("and a full page has a next one when there really is one more hit", async () => {
    expect(await answer(HAD, async () => undefined)).toEqual({ hits: 20, cursor: false, incomplete: false });
  });
});

describe("who may search", () => {
  it("nobody with an outside account, whose role has no Buddy Chat, or where it is off or not in the plan and they have no chat", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "sunny day");
    await setAccount("ben", "EXTERNAL");
    expect((await ask("ben", { text: "sunny" })).status).toBe(403);
    await setAccount("ben", "EMPLOYEE");
    await denyRole("EMPLOYEE");
    expect((await ask("ben", { text: "sunny" })).status).toBe(403);
    await denyRole(null);
    await settings({ enabled: false });
    expect(await found("ben", "sunny")).toEqual(["sunny day"]);
    expect((await ask("zed", { text: "sunny" })).status).toBe(403);
    await settings();
    await putInPlan(false);
    expect((await ask("zed", { text: "sunny" })).status).toBe(403);
    expect(await found("ben", "sunny")).toEqual(["sunny day"]);
  });
  it("sixty times a minute, and only with a word", async () => {
    for (const body of [{ text: "  " }, { text: "x".repeat(201) }, { text: "a", limit: 500 }, { text: "a", from: "2026-12-02T00:00:00Z", to: "2026-12-01T00:00:00Z" }, { text: "a", more: 1 }]) expect((await ask("ben", body)).status, JSON.stringify(body)).toBe(422);
    expect((await ask("ben", { text: "!!!" })).body.code).toBe("BUDDY_SEARCH_EMPTY");
    for (const text of ["%", "a'b", "\\", "1; DROP TABLE x"]) expect([200, 422]).toContain((await ask("ben", { text })).status);
    for (const cursor of ["x", "1.2", "9999999999999999.1.1"]) expect((await ask("ben", { text: "a", cursor })).status).toBe(200);
    let last = 200;
    for (let i = 0; i < 61 && last === 200; i++) last = (await ask("ben", { text: "sun" })).status;
    expect(last).toBe(429);
  });
  it("the words are in no log and no table", async () => {
    const chatId = await group("ana", ["ben"]);
    await sent("ana", chatId, "hippopotamus");
    const lines: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args) => void lines.push(args.map(String).join(" "))));
    await search("ben", "hippopotamus");
    await fill();
    await search("ben", "hippopotamus");
    for (const spy of spies) spy.mockRestore();
    expect(lines.join("\n").toLowerCase()).not.toContain("hippo");
    const counters = (await tenant.hrRateLimitCounter.findMany()).map((c) => JSON.stringify(c, (_k, v: unknown) => (typeof v === "bigint" ? String(v) : v)));
    const codes = (await tenant.buddySearchWord.findMany()).map((w) => Buffer.from(w.code).toString("latin1"));
    expect([...counters, ...codes].join(" ")).not.toContain("hippo");
  });
});

describe("the work of one request", () => {
  it("ends when it has read a lot of text, says how far it came, and goes on from there", async () => {
    const chatId = await group("ana", ["ben"]);
    // Nine megabytes that are not in the table yet, and the only hit is the oldest one.
    const filler = "lorem ipsum ".repeat(5_000);
    await writeMany(chatId, ids.ana, ["needle", ...Array.from({ length: 150 }, () => filler)]);
    const first = await search("ben", "needle");
    expect(first.hits).toEqual([]);
    expect(first.cursor).not.toBeNull();
    const second = await search("ben", { text: "needle", cursor: first.cursor! });
    expect([second.hits.length, second.cursor]).toEqual([1, null]);
  });
  it("ends at its limit, says how far it came, and goes on from there", async () => {
    const chatId = await group("ana", ["ben"]);
    await writeMany(chatId, ids.ana, ["needle first", ...Array.from({ length: 6_999 }, () => "needle in the hay")]);
    // Not in the table yet: the newest three thousand are read, and it says that there are more.
    expect(await search("ben", "first")).toMatchObject({ hits: [], incomplete: true });
    await fill();
    expect(await search("ben", "first")).toMatchObject({ hits: [{ seq: 2 }], incomplete: false, cursor: null });
    // Every message has the word, and none is by this person.
    let cursor: string | null | undefined;
    let requests = 0;
    do {
      const answer = await search("ben", { text: "needle", personId: ids.cara, ...(cursor ? { cursor } : {}) });
      expect(answer.hits).toEqual([]);
      cursor = answer.cursor;
      requests += 1;
    } while (cursor && requests < 9);
    expect(requests).toBe(2);
  }, 120_000);
});
