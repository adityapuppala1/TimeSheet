/** Pictures, videos, YouTube links, hashtags and mentions: the rules that need no database. */
import type { Request, Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_MEDIA_MAX, hrMediaInputOf, hrMediaInputSchema, hrMediaListSchema, hrMentionsOf, hrMentionToken, hrTagsOf, hrTextPieces, hrYoutubeEmbedUrl, parseHrYoutubeLink } from "@timesheet/shared";
import { mediaKindOf } from "../../src/services/hr-media/files.js";
import { handOutMediaCookie, MEDIA_COOKIE, mediaSession } from "../../src/services/hr-media/session.js";
import { withoutPeople } from "../../src/services/hr-media/text.js";
import { verifyAccessToken } from "../../src/utils/security.js";
import { env } from "../../src/config/env.js";
import { tenantContext } from "../../src/config/tenant-context.js";

const ID = "dQw4w9WgXcQ";
const words = { alt: "", decorative: true };

describe("a YouTube link", () => {
  it.each([
    [`https://www.youtube.com/watch?v=${ID}`, 0],
    [`https://youtube.com/watch?list=PL1&v=${ID}&t=1m30s`, 90],
    [`youtu.be/${ID}?t=42`, 42],
    [`https://m.youtube.com/shorts/${ID}`, 0],
    [`https://music.youtube.com/watch?v=${ID}&t=1h2m3s`, 3723],
    [`https://www.youtube-nocookie.com/embed/${ID}?start=7`, 7]
  ])("%s", (link, startSeconds) => expect(parseHrYoutubeLink(link)).toEqual({ youtubeId: ID, startSeconds }));

  it.each(["", "nonsense", "https://youtube.com/", "https://youtube.com/watch?v=short", `https://youtube.com.evil.test/watch?v=${ID}`, `https://evil.test/?u=https://youtu.be/${ID}`, `javascript:alert(1)//youtu.be/${ID}`, `https://user@youtu.be/${ID}`, `https://youtu.be:8443/${ID}`, `https://youtu.be/${ID}"onload=1`, "https://youtube.com/@channel", "https://www.youtube.com/embed/videoseries?list=PL1", "https://www.youtube.com/embed/live_stream?channel=UC1", "https://youtu.be/videoseries"])("refuses %s", (link) =>
    expect(parseHrYoutubeLink(link)).toBeNull()
  );

  it("plays from the address without cookies only", () => {
    expect(hrYoutubeEmbedUrl({ youtubeId: ID, startSeconds: 5 })).toBe(`https://www.youtube-nocookie.com/embed/${ID}?autoplay=1&rel=0&playsinline=1&start=5`);
  });
});

describe("the list of media", () => {
  it("wants words for who can't see it, or says that it only decorates", () => {
    expect(hrMediaInputSchema.safeParse({ kind: "IMAGE", fileId: "f", alt: " ", decorative: false }).success).toBe(false);
    expect(hrMediaInputSchema.safeParse({ kind: "IMAGE", fileId: "f", alt: "The new office", decorative: false }).success).toBe(true);
    expect(hrMediaInputSchema.safeParse({ kind: "IMAGE", fileId: "f", ...words }).success).toBe(true);
  });

  it(`holds ${HR_MEDIA_MAX} and no file twice`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ kind: "IMAGE", fileId: `f${i}`, ...words }));
    expect(hrMediaListSchema.safeParse(many(HR_MEDIA_MAX)).success).toBe(true);
    expect(hrMediaListSchema.safeParse(many(HR_MEDIA_MAX + 1)).success).toBe(false);
    expect(hrMediaListSchema.safeParse([...many(1), ...many(1)]).success).toBe(false);
  });

  it("is sent back as it was read", () => {
    const link = `https://youtu.be/${ID}?t=9`;
    const back = hrMediaInputOf({ kind: "YOUTUBE", youtubeId: ID, startSeconds: 9, link, ...words });
    expect(hrMediaInputSchema.parse(back)).toEqual({ kind: "YOUTUBE", link, ...words });
  });
});

describe("hashtags and mentions in a text", () => {
  it("finds hashtags of any script, as they are compared", () => {
    expect(hrTagsOf("#Diwali2026 and #दिवाली, #ÜBER_uns. (#Ok) #diwali2026")).toEqual(["diwali2026", "दिवाली", "über_uns", "ok"]);
  });

  it("leaves out what is none: a single letter, a part of a word or of an address, and more than 40 characters", () => {
    expect(hrTagsOf(`#a C#sharp https://x.test/#part &#123; ##two #${"x".repeat(41)}`)).toEqual([]);
  });

  it("cuts a text into pieces that make the text again", () => {
    const text = `Hello ${hrMentionToken("u-1")}, see #News\n#x and ${hrMentionToken("former")}!`;
    const pieces = hrTextPieces(text);
    expect(pieces.map((p) => p.text).join("")).toBe(text);
    expect(pieces.filter((p) => p.kind !== "TEXT")).toEqual([
      { kind: "PERSON", text: "@[u-1]", userId: "u-1" },
      { kind: "TAG", text: "#News", tag: "news" },
      { kind: "PERSON", text: "@[former]", userId: "former" }
    ]);
    expect(hrMentionsOf(text)).toEqual(["u-1"]);
  });

  it("stays fast on a long text that looks like many", () => {
    const began = performance.now();
    hrTextPieces("@[".repeat(25_000));
    hrTextPieces("#".repeat(50_000));
    expect(performance.now() - began).toBeLessThan(500);
  });

  it("gives a model no id, and puts people back in", () => {
    const { text, back } = withoutPeople(`Thanks ${hrMentionToken("u-1")} and ${hrMentionToken("u-2")}, and ${hrMentionToken("u-1")} again.`);
    expect(text).toBe("Thanks [person 1] and [person 2], and [person 1] again.");
    expect(back("[Person 2] and [person 1] did it, not [person 7].")).toBe("@[u-2] and @[u-1] did it, not .");
  });
});

describe("what a file is", () => {
  const head = (...parts: (string | number[])[]) => Buffer.concat([...parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))), Buffer.alloc(80)]);
  it("is decided by its first bytes", () => {
    expect(mediaKindOf(head([0xff, 0xd8, 0xff]))).toEqual({ kind: "IMAGE", family: "JPEG" });
    expect(mediaKindOf(head("\x89PNG\r\n\x1a\n"))).toEqual({ kind: "IMAGE", family: "PNG" });
    expect(mediaKindOf(head("GIF89a"))).toEqual({ kind: "IMAGE", family: "GIF" });
    expect(mediaKindOf(head("RIFF", [0, 0, 0, 0], "WEBP"))).toEqual({ kind: "IMAGE", family: "WEBP" });
    expect(mediaKindOf(head([0, 0, 0, 24], "ftypisom"))).toEqual({ kind: "VIDEO", mime: "video/mp4" });
    expect(mediaKindOf(head([0x1a, 0x45, 0xdf, 0xa3], "....webm"))).toEqual({ kind: "VIDEO", mime: "video/webm" });
  });
  it.each(["<svg xmlns='http://www.w3.org/2000/svg'>", "<html>", "%PDF-1.4", "PK\x03\x04", "RIFF....AVI "])("refuses %s", (start) => expect(mediaKindOf(head(start))).toBeNull());
});

describe("the cookie of a page that shows a file", () => {
  const ORG = "11111111-1111-4111-8111-111111111111";
  const OTHER = "22222222-2222-4222-8222-222222222222";
  const USER = "33333333-3333-4333-8333-333333333333";
  const SESSION = "44444444-4444-4444-8444-444444444444";
  const HOUR = 3_600_000;
  const row = { userId: USER, expiresAt: new Date(), lastSeenAt: new Date(), createdAt: new Date() };
  const findUnique = vi.fn(async () => row);
  const within = <T>(orgId: string, fn: () => T) => tenantContext.run({ orgId, orgSlug: "x", client: { session: { findUnique } } as never }, fn);
  const handOut = async (over: object = {}) => {
    const cookie = vi.fn();
    await within(ORG, () => handOutMediaCookie("announcements")({ method: "GET", headers: {}, user: { id: USER }, sessionId: SESSION, ...over } as unknown as Request, { cookie } as unknown as Response, () => undefined));
    return cookie.mock.calls as [string, string, Record<string, unknown>][];
  };
  const given = async () => (await handOut())[0]!;
  const asks = async (orgId: string, over: Partial<Request>, value: string) => {
    const req = { method: "GET", baseUrl: "/api/hr", path: "/announcements/mine/media/abc", headers: { cookie: `a=b; ${MEDIA_COOKIE}=${value}` }, ...over } as unknown as Request;
    await within(orgId, () => mediaSession(req, {} as Response, () => undefined));
    expect(req.byMediaCookie === true).toBe(req.headers.authorization !== undefined);
    return req.headers.authorization;
  };
  beforeEach(() => Object.assign(row, { userId: USER, expiresAt: new Date(Date.now() + 24 * HOUR), lastSeenAt: new Date(), createdAt: new Date() }));
  afterEach(() => void Object.assign(env, { SESSION_IDLE_TIMEOUT_MINUTES: 0 }));

  it("no script can read it, and it goes to its area only", async () => {
    const [name, , options] = await given();
    expect(name).toBe(MEDIA_COOKIE);
    expect(options).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/api/hr/announcements" });
  });

  it("names the session for a file, and for nothing else", async () => {
    const [, value] = await given();
    expect(verifyAccessToken((await asks(ORG, {}, value))!.slice(7))).toMatchObject({ sub: USER, sid: SESSION, org: ORG });
    for (const over of [{ path: "/announcements/mine" }, { path: "/announcements/x/withdraw" }, { path: "/people/media/abc" }, { method: "POST", path: "/announcements/media" }, { method: "DELETE" }]) expect(await asks(ORG, over, value)).toBeUndefined();
  });

  it("is refused in another workspace, when it was changed, and when it is over", async () => {
    const [, value] = await given();
    const [user, session, until, mac] = value.split(".");
    expect(await asks(OTHER, {}, value)).toBeUndefined();
    expect(await asks(ORG, {}, [OTHER, session, until, mac].join("."))).toBeUndefined();
    expect(await asks(ORG, {}, [user, session, Number(until) + 1000, mac].join("."))).toBeUndefined();
    vi.useFakeTimers({ now: Number(until) + 1 });
    expect(await asks(ORG, {}, value)).toBeUndefined();
    vi.useRealTimers();
  });

  it("never lasts longer than the session, and is not given anew while it is good", async () => {
    row.expiresAt = new Date(Date.now() + HOUR);
    const [, value, options] = await given();
    expect(Number(value.split(".")[2])).toBe(row.expiresAt.getTime());
    expect(options.maxAge).toBeLessThanOrEqual(HOUR);
    row.expiresAt = new Date(Date.now() - 1);
    expect(await handOut()).toEqual([]);
    row.expiresAt = new Date(Date.now() + 24 * HOUR);
    const [, fresh] = await given();
    expect(await handOut({ headers: { cookie: `${MEDIA_COOKIE}=${fresh}` } })).toEqual([]);
    expect(await handOut({ headers: { cookie: `${MEDIA_COOKIE}=${value}` } })).toHaveLength(1);
    expect(await handOut({ sessionId: OTHER, headers: { cookie: `${MEDIA_COOKIE}=${fresh}` } })).toHaveLength(1);
    expect(await handOut({ byMediaCookie: true })).toEqual([]);
  });

  it("opens nothing for a session that ran out, was left idle, or is somebody else's", async () => {
    const [, value] = await given();
    Object.assign(env, { SESSION_IDLE_TIMEOUT_MINUTES: 30 });
    expect(await asks(ORG, {}, value)).toBeDefined();
    row.lastSeenAt = new Date(Date.now() - 31 * 60_000);
    expect(await asks(ORG, {}, value)).toBeUndefined();
    row.lastSeenAt = new Date();
    row.userId = OTHER;
    expect(await asks(ORG, {}, value)).toBeUndefined();
    Object.assign(row, { userId: USER, expiresAt: new Date(Date.now() - 1) });
    expect(await asks(ORG, {}, value)).toBeUndefined();
  });
});
