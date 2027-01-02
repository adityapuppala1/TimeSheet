/** Push notifications: which addresses are called, and what a push can say. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { pushAddress } from "../../src/services/push/endpoint.js";
import { PLAIN_BYTES } from "../../src/services/push/encrypt.js";
import { requestOf } from "../../src/services/push/hook.js";
import { AREA_OF, chatWords, newMessageWords, noticeWords, payloadOf, requestWords, topicOf, trialWords } from "../../src/services/push/words.js";

describe("the addresses", () => {
  const before = { NODE_ENV: env.NODE_ENV, WEB_PUSH_TEST_ORIGIN: env.WEB_PUSH_TEST_ORIGIN };
  afterEach(() => Object.assign(env, before));

  it("takes the four push services", () => {
    for (const [url, service] of [
      ["https://fcm.googleapis.com/fcm/send/abc:def", "Google"],
      ["https://fcm.googleapis.com/wp/abc", "Google"],
      ["https://updates.push.services.mozilla.com/wpush/v2/gAAA", "Mozilla"],
      ["https://wns2-par02p.notify.windows.com/w/?token=abc", "Microsoft"],
      ["https://web.push.apple.com/QGuQ", "Apple"]
    ])
      expect(pushAddress(url)?.service, url).toBe(service);
  });

  it("takes nothing else", () => {
    for (const url of [
      "",
      "not an address",
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- an address that must be refused
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://fcm.googleapis.com:8443/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://fcm.googleapis.com@127.0.0.1/x",
      "https://fcm.googleapis.com.example.com/x",
      "https://example.com/fcm.googleapis.com",
      "https://evilpush.apple.com.example/x",
      "https://xpush.apple.com/x",
      "https://push.apple.com/x",
      "https://storage.googleapis.com/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://[::ffff:169.254.169.254]/latest",
      "https://169.254.169.254/latest/meta-data",
      "https://2130706433/",
      "https://localhost/x",
      "https://10.0.0.5/x",
      "https://metadata.google.internal/x",
      "https://fcm.googleapis.com./x",
      "https://.push.apple.com/x",
      "file:///etc/passwd",
      "gopher://fcm.googleapis.com/x"
    ])
      expect(pushAddress(url), url).toBeNull();
  });

  it("takes the trial's own service, but never in production", () => {
    Object.assign(env, { WEB_PUSH_TEST_ORIGIN: "http://127.0.0.1:9999" });
    expect(pushAddress("http://127.0.0.1:9999/x")?.service).toBe("trial");
    expect(pushAddress("http://127.0.0.1:9998/x")).toBeNull();
    Object.assign(env, { NODE_ENV: "production" });
    expect(pushAddress("http://127.0.0.1:9999/x")).toBeNull();
  });
});

describe("what a push says", () => {
  const ALLOWED = new Set(["There is news about your work.", "There is news about your time or a request.", "You have a new notification."]);

  /** The only ones that say more, each in the words of its own kind. Anything added here is read on a locked phone. */
  const PLAIN: Record<string, string> = {
    "hr.announcement": "New HR announcement",
    "hr.survey": "A survey for you",
    "hr.training": "Training for you",
    "hr.policy_published": "A company policy to read",
    "celebration.own_day": "Celebrations today",
    "celebration.team_day": "Celebrations today"
  };

  it("names its kind for six that everybody gets, and for no other", () => {
    for (const [category, area] of Object.entries(AREA_OF)) {
      if (area === null) continue;
      const { body } = noticeWords(area as "other", "n-1", { category: category as keyof typeof AREA_OF, link: "/app/inbox" });
      expect(body, category).toBe(PLAIN[category] ?? noticeWords(area as "other", "n-1").body);
    }
    // A manager is told of somebody else's training: not "for you".
    expect(noticeWords("news", "n-1", { category: "hr.training", link: "/app/team/training?focus=x" }).body).toBe("You have a new notification.");
  });

  it("is one of three sentences for every category, and none of them names HR, pay or health", () => {
    for (const [category, area] of Object.entries(AREA_OF)) {
      if (area === null) continue;
      expect(area, category).not.toBe("chat");
      const words = noticeWords(area as "other", "n-1");
      expect(ALLOWED.has(words.body), category).toBe(true);
      expect(Object.keys(words).sort()).toEqual(["body", "tag", "url"]);
    }
    for (const text of ALLOWED) expect(text).not.toMatch(/\bHR\b|salary|pay|health|sick|candidate|report|ticket/i);
  });

  it("puts everything about HR, hiring, faces and reports under the one neutral sentence, but for the four kinds of news", () => {
    const news = Object.keys(PLAIN).filter((category) => category.startsWith("hr."));
    for (const category of news) expect(AREA_OF[category as keyof typeof AREA_OF], category).toBe("news");
    for (const [category, area] of Object.entries(AREA_OF)) if (/^(hr|face|security|buddy|join|admin)\./.test(category) && !news.includes(category)) expect(area === "other" || area === null, category).toBe(true);
  });

  it("knows every category there is", () => {
    const source = readFileSync(new URL("../../src/services/notify.service.ts", import.meta.url), "utf8");
    const union = source.slice(source.indexOf("export type NotificationCategory"), source.indexOf("interface EmailPayload"));
    const named = [...union.matchAll(/^\s+\| "([\w.]+)"/gm)].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(100);
    expect(Object.keys(AREA_OF).sort()).toEqual([...new Set(named)].sort());
  });

  it("names who wrote a chat message only when allowed", () => {
    const message = { chatId: 7, seq: 12, threadSeq: null, why: "DIRECT" as const };
    expect(chatWords(message, null).body).toBe("You have a new message.");
    expect(chatWords({ ...message, why: "MENTION" }, null).body).toBe("You have a new message.");
    expect(chatWords(message, "Asha").body).toBe("New message from Asha");
    expect(chatWords({ ...message, why: "MENTION" }, "Asha").body).toBe("Asha mentioned you");
    expect(chatWords(message, `A\n${"x".repeat(200)}`).body.length).toBeLessThan(80);
    expect(chatWords(message, "Asha").url).toBe("/app/chat/7?message=12");
    expect(chatWords({ ...message, threadSeq: 9 }, "Asha").url).toBe("/app/chat/7?thread=9&message=12");
    // Of Private chat: the same words, and nothing that says so.
    expect(newMessageWords(null)).toEqual({ body: "You have a new message.", url: "/app/chat", tag: "chat-new" });
    expect(newMessageWords(" Asha\n Rao ")).toEqual({ body: "New message from Asha Rao", url: "/app/chat", tag: "chat-new" });
    expect(newMessageWords("x".repeat(200)).body.length).toBeLessThan(80);
  });

  it("opens only pages of this app", () => {
    for (const words of [noticeWords("time", "n-1"), chatWords({ chatId: 7, seq: 1, threadSeq: null, why: "DIRECT" }, null), trialWords()]) expect(words.url).toMatch(/^\/app\//);
  });

  it("fits, also with the longest names", () => {
    const longest = payloadOf("d".repeat(36), "ह".repeat(200), chatWords({ chatId: 2_147_483_647, seq: 2_147_483_647, threadSeq: 2_147_483_647, why: "MENTION" }, "ह".repeat(200)));
    expect(longest.length).toBeLessThanOrEqual(PLAIN_BYTES);
    expect(Object.keys(JSON.parse(longest.toString()) as object).sort()).toEqual(["body", "d", "tag", "title", "url"]);
  });

  it("has a topic push services take, different for each device", () => {
    expect(topicOf("d-1", "chat-7")).toMatch(/^[\w-]{32}$/);
    expect(topicOf("d-1", "chat-7")).toBe(topicOf("d-1", "chat-7"));
    expect(topicOf("d-1", "chat-7")).not.toBe(topicOf("d-2", "chat-7"));
  });
});

describe("a push for a request", () => {
  const ASKS = "asks for leave: 8 Mar 2027 to 10 Mar 2027, 3 days";
  it("fits with the longest names, and carries a secret only when there is one", () => {
    const words = requestWords({ who: "ह".repeat(200), asks: ASKS }, "n".repeat(36), "s".repeat(43));
    expect(payloadOf("d".repeat(36), "ह".repeat(200), words).length).toBeLessThanOrEqual(PLAIN_BYTES);
    expect(requestWords({ who: "Asha Rao", asks: ASKS }, "n-1", null)).toEqual({ body: `Asha Rao ${ASKS}`, url: "/app/open/n-1", tag: "notice-n-1" });
  });
  it("a name can't hide or turn the words after it", () => {
    for (const who of ["\u202EAsha", "Asha\u2066", "Asha\n\n", "\u0007Asha"]) expect(requestWords({ who, asks: ASKS }, "n-1", null).body).toBe(`Asha ${ASKS}`);
    expect(requestWords({ who: " \u200F ", asks: ASKS }, "n-1", null).body).toBe(`Somebody ${ASKS}`);
  });
  it("is one of six kinds, and only in the notice that asks: never the answer, pay, expenses, offers, HR changes or cases", () => {
    const keys = ["leaveRequestId", "wfhRequestId", "compOffRequestId", "overtimeClaimId", "regularizationRequestId", "timesheetId"];
    const found = (Object.keys(AREA_OF) as (keyof typeof AREA_OF)[]).flatMap((category) => keys.flatMap((key) => (requestOf(category, { [key]: "r-1" }) ? [`${category} ${requestOf(category, { [key]: "r-1" })!.kind}`] : [])));
    expect(found.sort()).toEqual(["leave.requested COMP_OFF", "leave.requested CORRECTION", "leave.requested LEAVE", "leave.requested OVERTIME", "leave.requested WFH", "timesheet.awaiting_review TIMESHEET"]);
    expect(requestOf("leave.requested", undefined)).toBeUndefined();
    expect(requestOf("leave.requested", { leaveRequestId: 7 })).toBeUndefined();
  });
});
