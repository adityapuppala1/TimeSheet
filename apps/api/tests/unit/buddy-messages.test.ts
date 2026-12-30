/** The rules of Buddy Chat's messages that need no database: what HTML is kept, who may read and write, blocks, and time limits. */
import { BUDDY_DEFAULT_SETTINGS, BUDDY_REACTIONS, buddyContactSchema, buddyMessagesQuery, buddyReactionSchema, buddySendSchema, type BuddySettings } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { accessOf, assertMayManage, chatBlock, knownChanges, knowsChange, maySee, newestSeq, serverMayRead, visibleSeqs, type ChatRow, type MemberRow } from "../../src/services/buddy/access.js";
import { assertBodyLength, assertFits, assertNothingBlocked, buddyPlainText, cleanBuddyHtml, cleanLine, cleanName, isEmptyBody, mentionedIds, mentions, renderBody } from "../../src/services/buddy/body.js";
import { directKeyOf, otherIn, pairBlock } from "../../src/services/buddy/direct.js";
import { inWindow } from "../../src/services/buddy/message-write.js";
import { BuddyKey, openBuddyNote, sealBuddyNote, sealWorkspaceKey, openWorkspaceKey } from "../../src/utils/buddy-crypto.js";

describe("the kinds of chats the server may read for itself", () => {
  it("are people's chats with a key; a private one or a kind nobody knows yet is refused, with a key and without", () => {
    for (const kind of ["DIRECT", "GROUP"]) {
      expect(serverMayRead({ kind, wrappedKey: "a key" }), kind).toBe(true);
      expect(serverMayRead({ kind, wrappedKey: null }), kind).toBe(false);
    }
    for (const kind of ["PRIVATE", "private", "direct", "", "SOMETHING_NEW"]) for (const wrappedKey of ["a key", null]) expect(serverMayRead({ kind, wrappedKey }), kind).toBe(false);
  });
});

const NAMES = new Map([["u-1", "Asha <b>Test"], ["everyone", "everyone"]]);
const stored = (html: string) => renderBody(cleanBuddyHtml(html), NAMES);
const codeOf = (work: () => unknown) => {
  try {
    work();
  } catch (error) {
    return (error as { code?: string }).code ?? "fault";
  }
  return "allowed";
};

describe("the HTML that is kept", () => {
  it("keeps what the editor makes", () => {
    const html = '<p><strong>a</strong><em>b</em><s>c</s><br /></p><ul data-type="taskList"><li data-type="taskItem" data-checked="true"><p>x</p></li></ul><ol><li>1</li></ol><blockquote>q</blockquote><pre><code>k</code></pre>';
    expect(stored(html)).toBe(html);
  });
  it.each([
    ["a script", "<p>a<script>alert(1)</script></p>", "<p>a</p>"],
    ["a style", "<style>p{display:none}</style><p>a</p>", "<p>a</p>"],
    ["an event", '<p onclick="x()" style="position:fixed" class="z" id="y">a</p>', "<p>a</p>"],
    ["a picture", '<p>a<img src=x onerror="alert(1)"></p>', "<p>a</p>"],
    ["a script link", '<a href="javascript:alert(1)">a</a>', "a"],
    ["a hidden script link", '<a href=" java\nscript:alert(1)">a</a>', "a"],
    ["a data link", '<a href="data:text/html,x">a</a>', "a"],
    ["a link into this app", '<a href="/uploads/hr/1.pdf">a</a>', "a"],
    ["a link without a scheme", '<a href="//bad.example">a</a>', "a"],
    ["a form", '<form action="https://bad.example"><input name="p"><button>Go</button></form>', "Go"],
    ["a frame", '<iframe src="https://bad.example"></iframe><p>a</p>', "<p>a</p>"],
    ["a drawing", "<svg><script>alert(1)</script></svg><p>a</p>", "<p>a</p>"],
    ["another span", '<span class="x" data-mention-label="Boss">a</span>', "a"]
  ])("removes %s", (_, html, expected) => expect(stored(html)).toBe(expected));
  it("a link says nothing about where it was clicked", () => {
    expect(stored('<a href="https://example.com/?a=1&b=2" target="_self" rel="opener">x</a>')).toBe('<a href="https://example.com/?a=1&amp;b=2" rel="noopener noreferrer nofollow" target="_blank">x</a>');
  });
  it("a mention shows the person's real name, whatever was sent", () => {
    const html = stored('<p><span data-mention-id="u-1" data-mention-label="The Boss">@The Boss</span></p>');
    expect(html).toBe('<p><span data-mention-id="u-1" data-mention-label="Asha &lt;b&gt;Test">@Asha &lt;b&gt;Test</span></p>');
    expect([mentions(html, "u-1"), mentions(html, "u-2")]).toEqual([true, false]);
    expect(mentions(stored('<span data-mention-id="everyone">x</span>'), "u-2")).toBe(true);
  });
  it("a mention of somebody else becomes its text, and nobody is mentioned by writing the mark", () => {
    expect(stored('<p><span data-mention-id="u-9">@Zoe &lt;i&gt;</span></p>')).toBe("<p>@Zoe &lt;i&gt;</p>");
    expect(mentionedIds(cleanBuddyHtml("<p>\uE0000\uE001</p>"))).toEqual([]);
    expect(mentionedIds(cleanBuddyHtml('<span data-mention-id="u-1"><span data-mention-id="u-2">x</span></span>'))).toEqual(["u-1"]);
    expect(mentions(stored('<p>data-mention-id="u-1"</p>'), "u-1")).toBe(false);
  });
  it.each(["&#xE000;0&#xE001;", "&#57344;0&#57345;", "&#xe000;5&#xe001;"])("a mark written as a number (%s) is taken out too, and mentions nobody", (mark) => {
    const body = cleanBuddyHtml(`<p>${mark}<span data-mention-id="u-1">${mark}</span></p>`);
    expect(mentionedIds(body)).toEqual(["u-1"]);
    expect(renderBody(body, new Map())).not.toMatch(/[\uE000\uE001]/);
  });
  it("text that can't be cleaned is refused, not a fault", () => {
    expect(codeOf(() => cleanBuddyHtml(null as never))).toBe("BUDDY_MESSAGE_INVALID");
    expect(renderBody({ template: "a\uE0003\uE001b", mentions: [] }, new Map())).toBe("ab");
  });
  it("cleaning again changes nothing", () => {
    for (const html of ["<p>a &lt;script&gt; &amp; b</p>", '<a href="https://example.com">x</a>', "<p><b>x</p></b>"]) expect(stored(stored(html))).toBe(stored(html));
  });
  it("counts what people see, and refuses nothing at all", () => {
    for (const html of ["", "<p></p>", "<p>&nbsp;\u200B\u2060</p>", "<ul><li></li></ul>"]) expect(codeOf(() => assertBodyLength(cleanBuddyHtml(html))), html).toBe("BUDDY_MESSAGE_EMPTY");
    expect(codeOf(() => assertBodyLength(cleanBuddyHtml(`<p>${"&amp;".repeat(8000)}</p>`)))).toBe("allowed");
    expect(codeOf(() => assertBodyLength(cleanBuddyHtml(`<p>${"a".repeat(8001)}</p>`)))).toBe("BUDDY_MESSAGE_TOO_LONG");
    expect(codeOf(() => assertFits("<p></p>".repeat(9400)))).toBe("BUDDY_MESSAGE_TOO_LONG");
    expect(isEmptyBody(cleanBuddyHtml("<p> </p>"))).toBe(true);
  });
  it("a preview is one line of plain text", () => {
    expect(buddyPlainText("<p>One &amp; two</p><p>three<br />four</p>", 100)).toBe("One & two three four");
    expect(buddyPlainText("<p>abcdef</p>", 4)).toBe("abc…");
  });
  it("names and notes hold one line, without characters that turn text around", () => {
    expect(cleanName(" Team\n\u202Eevil\u202C  A ")).toBe("Team evil A");
    expect(codeOf(() => cleanName("\u200B"))).toBe("BUDDY_NAME_EMPTY");
    expect(cleanLine("a\n\n\n\nb", true)).toBe("a\n\nb");
  });
});

describe("blocked words and sites", () => {
  const settings: BuddySettings = { ...BUDDY_DEFAULT_SETTINGS, blockedWords: ["bluebird", "red kite"], blockedSites: ["bad.example"] };
  it.each([
    ["<p>the BlueBird flies</p>", "BUDDY_WORD_BLOCKED"],
    ["<p>blue<strong>bird</strong></p>", "BUDDY_WORD_BLOCKED"],
    ["<p>a red   kite</p>", "BUDDY_WORD_BLOCKED"],
    ["<p>kite red bluebirds</p>", "allowed"],
    ["<p>see www.bad.example/x</p>", "BUDDY_SITE_BLOCKED"],
    ['<a href="https://good.example@bad.example/">x</a>', "BUDDY_SITE_BLOCKED"],
    ['<a href="https://BAD.example">x</a>', "BUDDY_SITE_BLOCKED"],
    ["<p>it is bad.example.</p>", "BUDDY_SITE_BLOCKED"],
    ["<p>well...bad.example</p>", "BUDDY_SITE_BLOCKED"],
    ["<p>notbad.example</p>", "allowed"]
  ])("%s", (html, expected) => expect(codeOf(() => assertNothingBlocked(settings, html))).toBe(expected));
});

const chat = (over: Partial<ChatRow> = {}): ChatRow => ({ id: 7, kind: "GROUP", directKey: null, titleEnc: null, descriptionEnc: null, whoCanSend: "EVERYONE", whoCanAdd: "ADMINS", pictureId: null, pictureAt: null, wrappedKey: "k", lastSeq: 20, lastChangeSeq: 30, lastMessageAt: null, createdById: "a", archivedAt: null, ...over });
const member = (over: Partial<MemberRow> = {}): MemberRow => ({ chatId: 7, userId: "a", role: "MEMBER", leftAt: null, fromSeq: 5, toSeq: null, toChangeSeq: null, leftTitleEnc: null, lastReadSeq: 0, mutedUntil: null, favourite: false, ...over });
const LEFT = { leftAt: new Date(), toSeq: 12, toChangeSeq: 17 };

describe("who may read and write in a chat", () => {
  it("nobody without a row, with the row of another chat, or once the chat's key is gone", () => {
    expect([accessOf(null, member()), accessOf(chat(), null), accessOf(chat(), member({ chatId: 8 })), accessOf(chat({ wrappedKey: null }), member()), accessOf(chat(), member({ leftAt: new Date() }))]).toEqual([null, null, null, null, null]);
  });
  it("somebody in it sees what came after they joined, somebody who left only up to then", () => {
    const now = accessOf(chat(), member())!;
    const then = accessOf(chat(), member(LEFT))!;
    expect([5, 6, 12, 13, 21].map((seq) => maySee(now, seq))).toEqual([false, true, true, true, true]);
    expect([5, 6, 12, 13, 21].map((seq) => maySee(then, seq))).toEqual([false, true, true, false, false]);
    expect([visibleSeqs(now), visibleSeqs(then)]).toEqual([{ gt: 5 }, { gt: 5, lte: 12 }]);
    expect([newestSeq(now), newestSeq(then)]).toEqual([20, 12]);
  });
  it("somebody who left knows changes up to then, decided by numbers; without one, none", () => {
    const [now, then, old] = [accessOf(chat(), member())!, accessOf(chat(), member(LEFT))!, accessOf(chat(), member({ ...LEFT, toChangeSeq: null }))!];
    expect([0, 17, 18].map((n) => [now, then, old].map((access) => knowsChange(access, n)))).toEqual([[true, true, true], [true, true, false], [true, false, false]]);
    expect([now, then, old].map(knownChanges)).toEqual([{}, { lte: 17 }, { lte: 0 }]);
  });
  it("writing stops for who left, in an archive, and where only admins send", () => {
    const block = (c: Partial<ChatRow>, m: Partial<MemberRow>) => chatBlock(accessOf(chat(c), member(m))!);
    expect([block({}, {}), block({}, { ...LEFT, role: "OWNER" }), block({ archivedAt: new Date() }, { role: "OWNER" }), block({ whoCanSend: "ADMINS" }, {}), block({ whoCanSend: "ADMINS" }, { role: "ADMIN" }), block({ whoCanSend: "?" }, {})]).toEqual([null, "LEFT", "ARCHIVED", "ADMINS_ONLY", null, "ADMINS_ONLY"]);
  });
  it("changing a group takes a role in it now", () => {
    const may = (who: "MANAGER" | "OWNER", c: Partial<ChatRow>, m: Partial<MemberRow>, archivedToo?: boolean) => codeOf(() => assertMayManage(accessOf(chat(c), member(m))!, who, archivedToo));
    expect([may("MANAGER", {}, {}), may("MANAGER", {}, { role: "ADMIN" }), may("OWNER", {}, { role: "ADMIN" }), may("OWNER", {}, { role: "OWNER" })]).toEqual(["BUDDY_NOT_ALLOWED", "allowed", "BUDDY_NOT_ALLOWED", "allowed"]);
    expect([may("OWNER", {}, { ...LEFT, role: "OWNER" }), may("OWNER", { kind: "DIRECT" }, { role: "OWNER" })]).toEqual(["BUDDY_LEFT", "BUDDY_NOT_A_GROUP"]);
    const old = { archivedAt: new Date() };
    expect([may("OWNER", old, { role: "OWNER" }), may("OWNER", old, { role: "OWNER" }, true)]).toEqual(["BUDDY_ARCHIVED", "allowed"]);
  });
});

describe("two people", () => {
  it("have one key, whoever begins", () => {
    expect(directKeyOf("b", "a")).toBe(directKeyOf("a", "b"));
    expect(otherIn({ directKey: "a:b" }, "a")).toBe("b");
  });
  it.each([
    // mine, theirs, buddies only, reachable → when trying, and what is shown before
    [null, null, false, true, null, null],
    ["BLOCKED", null, false, true, "YOU_BLOCKED", "YOU_BLOCKED"],
    [null, "BLOCKED", false, true, "PERSON_UNAVAILABLE", null],
    [null, null, false, false, "PERSON_UNAVAILABLE", "PERSON_UNAVAILABLE"],
    ["INVITED", null, true, true, "REQUEST_NEEDED", "REQUEST_NEEDED"],
    ["INVITED", "BLOCKED", true, true, "REQUEST_NEEDED", "REQUEST_NEEDED"],
    ["BUDDY", "BUDDY", true, true, null, null],
    ["BUDDY", "BLOCKED", true, true, "PERSON_UNAVAILABLE", null]
  ] as const)("I: %s, they: %s, buddies only: %s, reachable: %s", (mine, theirs, only, reachable, trying, shown) => {
    expect([pairBlock({ mine, theirs }, only, reachable, false), pairBlock({ mine, theirs }, only, reachable, true)]).toEqual([trying, shown]);
  });
});

it("own messages can be changed for as long as the workspace says", () => {
  const now = Date.parse("2027-02-01T12:00:00Z");
  const ago = (hours: number) => new Date(now - hours * 3_600_000);
  expect([inWindow("HOUR", ago(1), now), inWindow("HOUR", ago(1.01), now), inWindow("DAY", ago(24), now), inWindow("DAY", ago(24.1), now), inWindow("ANY_TIME", ago(9999), now), inWindow("NEVER", ago(0), now)]).toEqual([true, false, true, false, true, false]);
});

it("a request's words open only for the two people, in their direction", () => {
  const ref = { orgId: "org-a", version: 1 };
  const key = openWorkspaceKey(sealWorkspaceKey(BuddyKey.random(), ref), ref);
  const between = { orgId: "org-a", fromId: "a", toId: "b" };
  const sealed = sealBuddyNote("Hello from the lift", between, { version: 1, key });
  expect(sealed).not.toContain("Hello");
  expect(openBuddyNote(sealed, between, { version: 1, key })).toBe("Hello from the lift");
  for (const other of [{ ...between, fromId: "b", toId: "a" }, { ...between, toId: "c" }, { ...between, orgId: "org-b" }]) expect(codeOf(() => openBuddyNote(sealed, other, { version: 1, key }))).toBe("BUDDY_DECRYPT_FAILED");
});

it("what is sent is limited before anything looks at it", () => {
  const clientId = "0b0e3c53-6f0b-4f0e-9d53-0f2b1c1d2e3f";
  expect(buddySendSchema.safeParse({ clientId, html: "x", senderId: "b" }).success).toBe(false);
  expect(buddySendSchema.safeParse({ clientId: "1", html: "x" }).success).toBe(false);
  expect(buddySendSchema.safeParse({ clientId, html: "x".repeat(60_001) }).success).toBe(false);
  expect(buddyReactionSchema.safeParse({ emoji: "<b>", on: true }).success).toBe(false);
  expect(buddyMessagesQuery.safeParse({ limit: "101" }).success).toBe(false);
  expect(buddyMessagesQuery.safeParse({ before: "5", around: "5" }).success).toBe(false);
  expect(buddyContactSchema.safeParse({ action: "ACCEPT", note: "x" }).success).toBe(false);
  const all = BUDDY_REACTIONS.flatMap((g) => g.emoji);
  expect(new Set(all).size).toBe(all.length);
});
