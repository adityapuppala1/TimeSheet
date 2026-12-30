/** Push notifications: which addresses are called, and what a push can say. */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { env } from "../../src/config/env.js";
import { pushAddress } from "../../src/services/push/endpoint.js";
import { PLAIN_BYTES } from "../../src/services/push/encrypt.js";
import { AREA_OF, chatWords, newMessageWords, noticeWords, payloadOf, topicOf, trialWords } from "../../src/services/push/words.js";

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

  it("puts everything about HR, hiring, faces and reports under the one neutral sentence", () => {
    for (const [category, area] of Object.entries(AREA_OF)) if (/^(hr|face|security|buddy|join|admin)\./.test(category)) expect(area === "other" || area === null, category).toBe(true);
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
