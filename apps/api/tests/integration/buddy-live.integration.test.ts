/** The live connection over real HTTP: who is told what, once, and when a connection ends. Invented people only. */
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import jwt from "jsonwebtoken";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDDY_DEFAULT_SETTINGS } from "@timesheet/shared";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { tellPrivate } from "../../src/services/buddy/private/events.js";
import { privateTx } from "../../src/services/buddy/private/rows.js";
import type { BuddyCaller } from "../../src/services/buddy/gate.js";
import { encryptSecret } from "../../src/utils/encryption.js";
import { buddyHealth } from "../../src/services/buddy/live/health.js";
import { listenForCommits } from "../../src/services/buddy/live/bus.js";
import { buddyLiveMost, closeBuddyStreams, hearCommits, openConnection, reopenBuddyStreamsForTests } from "../../src/services/buddy/live/hub.js";
import { appClient, call, closeWorld, contact, denyRole, direct, events, freshChats, group, ids, inOrg, openWorld, ORG, putInPlan, sent, setAccount, setStatus, settings, tenant, view, type Who } from "../helpers/buddy-world.js";
import { closeAll, listen, openStream, server, session, settle, tokenOf, wait } from "../helpers/buddy-streams.js";

beforeAll(async () => {
  await openWorld();
  await listen();
});
beforeEach(async () => {
  reopenBuddyStreamsForTests();
  await freshChats();
});
afterEach(() => {
  closeAll();
  hearCommits();
});
afterAll(async () => {
  closeBuddyStreams();
  server.close();
  await tenant.session.deleteMany({ where: { userId: { in: Object.values(ids) } } });
  await closeWorld();
});

/** As if everything were done on another server: this one hears of nothing, and reads it from the table. */
async function elsewhere<T>(work: () => Promise<T>): Promise<T> {
  listenForCommits(null);
  try {
    return await work();
  } finally {
    hearCommits();
  }
}
const times = (list: string[], wanted: string) => list.filter((l) => l === wanted).length;

describe("the connection", () => {
  it("is an event stream that nothing on the way may hold back or keep", async () => {
    const stream = await openStream("ana");
    expect(stream.status).toBe(200);
    expect(stream.headers["content-type"]).toBe("text/event-stream; charset=utf-8");
    expect(stream.headers["cache-control"]).toBe("no-store, no-transform");
    expect(stream.headers["x-accel-buffering"]).toBe("no");
    expect(stream.headers["content-encoding"]).toBeUndefined();
    expect(stream.events[0]).toEqual({ kind: "ready", streamId: expect.any(String), presence: true });
  });

  it("takes the token from the header only", async () => {
    const token = tokenOf("ana");
    for (const query of [`?token=${token}`, `?access_token=${token}`, `?authorization=Bearer%20${token}`]) expect((await openStream("ana", { query, header: false })).status).toBe(401);
  });

  it("is refused to everybody who may not write now", async () => {
    await group("ana", ["ben"]);
    expect((await openStream("ana", { token: tokenOf("ana", undefined, "org-somewhere-else") })).status).toBe(401);
    await setAccount("ben", "EXTERNAL");
    expect((await openStream("ben")).body).toContain("BUDDY_ACCOUNT");
    await denyRole("EMPLOYEE");
    expect((await openStream("ana")).status).toBe(403);
    await denyRole(null);
    await putInPlan(false);
    expect((await openStream("ana")).body).toContain("BUDDY_NOT_IN_PLAN");
    await putInPlan(true);
    // Reading goes on, but there is nothing new to tell.
    await settings({ enabled: false });
    expect((await call("ana", "get", "/chats")).status).toBe(200);
    expect((await openStream("ana")).body).toContain("BUDDY_OFF");
  });

  it("sends a heartbeat every 25 seconds", async () => {
    const stream = await openStream("ana");
    expect(stream.raw()).not.toContain("\n:\n\n");
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 26_000);
    await wait(1_200);
    vi.restoreAllMocks();
    expect(stream.raw()).toContain("\n:\n\n");
  });

  it("closes the oldest one when a person opens a fourth", async () => {
    const four = [await openStream("ana"), await openStream("ana"), await openStream("ana"), await openStream("ana")];
    await openStream("ben");
    await four[0].end();
    expect(four[0].got()).toEqual(["bye REPLACED"]);
    const chatId = await group("ben", ["ana"]);
    for (const stream of four.slice(1)) await stream.until(`added ${chatId}`);
  });

  it("ends a little before its token does", async () => {
    const claims = { ...(jwt.decode(tokenOf("ana")) as jwt.JwtPayload) };
    delete claims.exp;
    delete claims.iat;
    const stream = await openStream("ana", { token: jwt.sign(claims, process.env.JWT_ACCESS_SECRET ?? "", { expiresIn: 7 }) });
    await stream.end(4_000);
    expect(stream.got()).toEqual(["bye TOKEN"]);
  });

  it("only so many workspaces at once: one more is told to come back, and a place is free when its last connection closes", async () => {
    const second = `${ORG}-second`;
    await controlPrisma.organization.create({ data: { id: second, name: "Second", slug: second, status: "ACTIVE", planTier: "TEAM", database: { create: { encryptedDsn: encryptSecret(process.env.DATABASE_URL ?? ""), host: "test", databaseName: "test" } } } });
    /** A connection of the second workspace, without its sign-in. */
    const open = async () => {
      const headers: Record<string, string> = {};
      const res = Object.assign(new EventEmitter(), { destroyed: false, status: () => res, set: (name: string | object, value?: string) => (typeof name === "string" && (headers[name] = value!), res), flushHeaders: () => undefined, write: () => true, writableLength: 0, end: () => undefined, destroy: () => undefined });
      const caller = { id: ids.zed, orgId: second, settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true } } as BuddyCaller;
      const refused = await openConnection(caller, { authorization: "", sessionId: null, tokenEndsAt: null }, res as never, { allowedAt: Date.now(), again: false }).then(() => null, (error: unknown) => error);
      return { headers, refused, close: () => res.emit("close") };
    };
    const most = buddyLiveMost.rooms;
    buddyLiveMost.rooms = 1;
    try {
      const ana = await openStream("ana");
      const late = await open();
      expect(late.refused).toMatchObject({ statusCode: 503, code: "BUDDY_LIVE_UNAVAILABLE", details: { retryAfterSeconds: 60 } });
      expect(late.headers["Retry-After"]).toBe("60");
      // The workspace that is in stays in, with everybody who joins it.
      const ben = await openStream("ben");
      expect(ben.status).toBe(200);
      ana.close();
      await wait(100);
      expect((await open()).refused).not.toBeNull();
      ben.close();
      await wait(100);
      const inside = await open();
      expect(inside.refused).toBeNull();
      const answer = await openStream("ana");
      expect([answer.status, answer.headers["retry-after"], JSON.parse(answer.body).code]).toEqual([503, "60", "BUDDY_LIVE_UNAVAILABLE"]);
      inside.close();
      expect((await openStream("ana")).status).toBe(200);
    } finally {
      buddyLiveMost.rooms = most;
      await controlPrisma.organization.delete({ where: { id: second } });
    }
  });
  it("asks nothing of the database once nobody is connected", async () => {
    (await openStream("ana")).close();
    await settle();
    const client = await appClient();
    const asked = vi.spyOn(client, "$queryRaw");
    await settle();
    expect(asked).not.toHaveBeenCalled();
  });
});

describe("who is told", () => {
  it("the people in the chat, with ids and numbers only, and nobody else", async () => {
    const others: Who[] = ["zed", "sup", "dev"];
    const [ana, ben, ...rest] = await Promise.all((["ana", "ben", ...others] as Who[]).map((w) => openStream(w)));
    const chatId = await group("ana", ["ben", "cara"]);
    const { seq } = await sent("ana", chatId, "Pasta today");
    await call("ben", "put", `/chats/${chatId}/messages/${seq}/reactions`, { emoji: "🎉", on: true }).expect(200);
    await call("ben", "put", `/chats/${chatId}/read`, { seq }).expect(200);
    await ana.until(`change ${chatId} ${seq}`);
    await ana.until(`receipt ${chatId} ${seq}`);
    await ben.until(`read ${chatId} ${seq}`);
    await settle();
    expect(ana.got()).toEqual([`added ${chatId}`, `message ${chatId} 1`, `message ${chatId} ${seq}`, `change ${chatId} ${seq}`, `receipt ${chatId} ${seq}`]);
    // Only the reader's own devices hear who it was that read.
    expect(ana.got().join()).not.toContain(`read ${chatId}`);
    for (const stream of rest) expect(stream.got()).toEqual([]);
    expect(ana.raw() + ben.raw()).not.toMatch(/Pasta|Lunch|Example/);
    const fields = new Set(ana.events.flatMap((e) => Object.keys(e)));
    expect([...fields].sort()).toEqual(["chatId", "kind", "presence", "seq", "streamId"]);
  });

  it("marks for each person what concerns them directly: a direct message, and a mention", async () => {
    const [ana, ben, cara] = await Promise.all((["ana", "ben", "cara"] as Who[]).map((w) => openStream(w)));
    const [team, pair] = [await group("ana", ["ben", "cara"]), await direct("ana", "ben")];
    const plain = await sent("ana", team, "For all to read");
    const named = (await call("ana", "post", `/chats/${team}/messages`, { clientId: randomUUID(), html: `<p><span data-mention-id="${ids.ben}" data-mention-label="x">@x</span></p>` }).expect(201)).body.message;
    const one = await sent("ana", pair, "Just you");
    await Promise.all([ana.until(`message ${pair} ${one.seq}`), ben.until(`message ${pair} ${one.seq} true`), cara.until(`message ${team} ${named.seq}`)]);
    const marked = (stream: typeof ana) => stream.events.filter((e) => (e as { notify?: boolean }).notify).map((e) => [e.kind, (e as { chatId: number }).chatId, (e as { seq: number }).seq]);
    expect([marked(ana), marked(ben), marked(cara)]).toEqual([[], [["message", team, named.seq], ["message", pair, one.seq]], []]);
    expect(plain.seq).toBeLessThan(named.seq);
  });

  it("nobody hears of a message from before they came", async () => {
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, "Before");
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.cara] }).expect(200);
    const [ben, cara] = [await openStream("ben"), await openStream("cara")];
    await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: "<p>Changed</p>" }).expect(200);
    await ben.until(`change ${chatId} ${seq}`);
    const { seq: next } = await sent("ana", chatId, "After");
    await cara.until(`message ${chatId} ${next}`);
    expect(cara.got()).toEqual([`message ${chatId} ${next}`]);
  });

  it.each([
    ["on this server", <T,>(work: () => Promise<T>) => work()],
    ["on another server", elsewhere]
  ])("somebody taken out %s hears that, and then nothing more", async (_where, at) => {
    const chatId = await group("ana", ["ben", "cara"]);
    const [ben, cara] = [await openStream("ben"), await openStream("cara")];
    await at(() => call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200));
    await ben.until(`removed ${chatId}`);
    const { seq } = await sent("ana", chatId, "Without Ben");
    await cara.until(`message ${chatId} ${seq}`);
    await settle();
    expect(ben.got()).toEqual([`removed ${chatId}`]);
  });

  it("what is only somebody's own goes to their devices only", async () => {
    const chatId = await group("ana", ["ben"]);
    const [ana, phone, ben] = [await openStream("ana"), await openStream("ana"), await openStream("ben")];
    await call("ana", "put", `/chats/${chatId}/draft`, { html: "<p>Not yet</p>" }).expect(204);
    await call("ana", "put", `/chats/${chatId}/mine`, { favourite: true }).expect(204);
    await contact("ana", "zed", "INVITE").expect(200);
    for (const stream of [ana, phone]) {
      await stream.until("contact");
      expect(stream.got()).toEqual([`draft ${chatId}`, `mine ${chatId}`, "contact"]);
    }
    await settle();
    expect(ben.got()).toEqual([]);
  });

  it("something of Private chat is told to that person alone, whether they are in a chat or not, and says nothing else", async () => {
    const [zed, phone, ben] = [await openStream("zed"), await openStream("zed"), await openStream("ben")];
    await inOrg(() => privateTx((tx) => tellPrivate(tx, [ids.zed])));
    for (const stream of [zed, phone]) await stream.until("private");
    await settle();
    expect([zed.got(), phone.got(), ben.got()]).toEqual([["private"], ["private"], []]);
  });

  it("a block is told to the one who set it, and to nobody else", async () => {
    await direct("ana", "ben");
    const [ana, ben] = [await openStream("ana"), await openStream("ben")];
    await contact("ana", "ben", "BLOCK").expect(200);
    await ana.until("contact");
    await settle();
    expect(ben.got()).toEqual([]);
  });
});

describe("once, and not missed", () => {
  it("a message sent on another server arrives within two seconds, once", async () => {
    const chatId = await group("ana", ["ben"]);
    const ben = await openStream("ben");
    const { seq } = await elsewhere(() => sent("ana", chatId, "From elsewhere"));
    await ben.until(`message ${chatId} ${seq}`, 2_000);
    await settle();
    expect(ben.got()).toEqual([`message ${chatId} ${seq}`]);
  });

  it("an event that commits after later ones arrives, once", async () => {
    const chatId = await group("ana", ["ben"]);
    const ben = await openStream("ben");
    const { count } = { count: 6 };
    let seq = 0;
    await tenant.$transaction(
      async (tx) => {
        // Its id is given here, before all the others'.
        await tx.$executeRaw`INSERT INTO \`BuddyEvent\` (chatId, kind, seq, createdAt) VALUES (${chatId}, 'change', 777, UTC_TIMESTAMP(3))`;
        for (let i = 0; i < count; i += 1) seq = (await sent("ana", chatId, `Later ${i}`)).seq;
        await ben.until(`message ${chatId} ${seq}`);
        await settle();
        expect(ben.got()).not.toContain(`change ${chatId} 777`);
      },
      { timeout: 20_000 }
    );
    await ben.until(`change ${chatId} 777`, 2_000);
    await settle();
    expect(times(ben.got(), `change ${chatId} 777`)).toBe(1);
    expect(new Set(ben.got()).size).toBe(ben.got().length);
    expect(ben.got()).toHaveLength(count + 1);
  });

  it("many messages at once arrive once each, in the order of their numbers", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const streams = [await openStream("ana"), await openStream("ben"), await openStream("cara")];
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => sent((["ana", "ben", "cara"] as const)[i % 3], chatId, `Quick ${i}`)));
    const last = Math.max(...all.map((m) => m.seq));
    for (const stream of streams) await stream.until(`message ${chatId} ${last}`);
    await settle();
    const wanted = all.map((m) => m.seq).sort((a, b) => a - b).map((seq) => `message ${chatId} ${seq}`);
    for (const stream of streams) expect(stream.got().filter((l) => l.startsWith("message"))).toEqual(wanted);
    expect(buddyHealth(ORG).minutes.reduce((n, m) => n + m.delivered.reduce((a, b) => a + b, 0), 0)).toBeGreaterThanOrEqual(90);
  });

  it("what a failed read did not deliver comes with the next one", async () => {
    const chatId = await group("ana", ["ben"]);
    const ben = await openStream("ben");
    await wait(300);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = await appClient();
    const real = client.buddyChatMember.findMany.bind(client.buddyChatMember);
    let failed = 0;
    vi.spyOn(client.buddyChatMember, "findMany").mockImplementation(((args: { select?: { fromSeq?: boolean; toSeq?: boolean } }) => {
      if (args.select?.fromSeq && !args.select.toSeq && failed < 1) {
        failed += 1;
        return Promise.reject(new Error("The database went away."));
      }
      return real(args as never);
    }) as never);
    const { seq } = await sent("ana", chatId, "Stormy");
    await ben.until(`message ${chatId} ${seq}`);
    expect(failed).toBe(1);
    vi.restoreAllMocks();
    await settle();
    expect(ben.got()).toEqual([`message ${chatId} ${seq}`]);
  });

  it("old event rows are deleted while somebody is connected", async () => {
    await tenant.$executeRaw`INSERT INTO \`BuddyEvent\` (chatId, kind, seq, createdAt) VALUES (1, 'message', 1, UTC_TIMESTAMP(3) - INTERVAL 11 MINUTE), (1, 'message', 2, UTC_TIMESTAMP(3) - INTERVAL 9 MINUTE)`;
    await openStream("ana");
    const now = Date.now();
    // In two steps, each under the 60 seconds after which a connection without a check ends.
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 50_000);
    await wait(1_300);
    clock.mockImplementation(() => now + 65_000);
    await wait(1_300);
    vi.restoreAllMocks();
    await wait(1_500);
    expect(await events(1)).toEqual(["message 2"]);
  });
});

describe("staying connected", () => {
  /** What each way of losing access does, through the app's own client (this server) or without it (another one). */
  const ways: [string, (client: typeof tenant, sid: string) => Promise<unknown>][] = [
    ["signing out", (client, sid) => client.session.update({ where: { id: sid }, data: { revokedAt: new Date() } })],
    ["being signed out everywhere", (client) => client.session.updateMany({ where: { userId: ids.ben, revokedAt: null }, data: { revokedAt: new Date() } })],
    ["a deactivated account", (client) => client.user.update({ where: { id: ids.ben }, data: { status: "INACTIVE" } })],
    ["an account that becomes External", (client) => client.user.update({ where: { id: ids.ben }, data: { accountType: "EXTERNAL" } })]
  ];
  it.each(ways)("%s ends it at once on the same server, and nobody else's", async (_name, act) => {
    const sid = await session("ben");
    const [ben, ana] = [await openStream("ben", { token: tokenOf("ben", sid) }), await openStream("ana")];
    await act(await appClient(), sid);
    await ben.end(1_500);
    expect(ben.got()).toEqual(["bye REFUSED"]);
    expect(ana.ended()).toBe(false);
  });
  it.each(ways)("%s on another server ends it with the next check", async (_name, act) => {
    const sid = await session("ben");
    const ben = await openStream("ben", { token: tokenOf("ben", sid) });
    await wait(300);
    await act(tenant, sid);
    await wait(1_200);
    expect(ben.ended()).toBe(false);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 49_000);
    await ben.end();
    expect(ben.got()).toEqual(["bye REFUSED"]);
  });

  it("a change that commits late still ends it: it is asked again a moment later", async () => {
    const ben = await openStream("ben");
    const client = await appClient();
    await client.$transaction(async (tx) => {
      await tx.user.update({ where: { id: ids.ben }, data: { status: "INACTIVE" } });
      await wait(600);
      expect(ben.ended()).toBe(false);
    });
    await ben.end(2_500);
    expect(ben.got()).toEqual(["bye REFUSED"]);
  });

  it("signing out while the connection is being opened ends it too", async () => {
    const sid = await session("ben");
    const client = await appClient();
    const real = client.buddyWorkspaceKey.findFirst.bind(client.buddyWorkspaceKey);
    let out = false;
    vi.spyOn(client.buddyWorkspaceKey, "findFirst").mockImplementation((async (args: never) => {
      const key = await real(args);
      // The session was already looked at, and the connection is not there yet.
      if (!out) {
        out = true;
        await client.session.update({ where: { id: sid }, data: { revokedAt: new Date() } });
      }
      return key;
    }) as never);
    const ben = await openStream("ben", { token: tokenOf("ben", sid) });
    vi.restoreAllMocks();
    await ben.end(1_500);
    expect(out).toBe(true);
    expect(ben.got()).toEqual(["bye REFUSED"]);
  });

  it("the role and the plan are asked again too, and switching Buddy Chat off ends every connection at once", async () => {
    const [ben, dev] = [await openStream("ben"), await openStream("dev")];
    await denyRole("EMPLOYEE");
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now + 49_000);
    await ben.end();
    expect(dev.ended()).toBe(false);
    clock.mockRestore();
    await denyRole(null);
    await putInPlan(false);
    now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 98_000);
    await dev.end();
    vi.restoreAllMocks();
    await putInPlan(true);
    const ana = await openStream("ana");
    const { version, settings: saved } = (await call("sup", "get", "/settings").expect(200)).body;
    await call("sup", "put", "/settings", { version, settings: { ...BUDDY_DEFAULT_SETTINGS, ...saved, enabled: false } }).expect(200);
    await ana.end(1_500);
    expect(ana.got()).toEqual(["bye REFUSED"]);
  });

  it("without an answer for 60 seconds it ends", async () => {
    const ana = await openStream("ana");
    await wait(500);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 61_000);
    await ana.end();
    expect(ana.got()).toEqual(["bye SERVER"]);
  });

  it("a server that stops says so to everybody, and takes no new ones", async () => {
    const [ana, ben] = [await openStream("ana"), await openStream("ben")];
    closeBuddyStreams();
    await Promise.all([ana.end(1_000), ben.end(1_000)]);
    expect([...ana.got(), ...ben.got()]).toEqual(["bye SERVER", "bye SERVER"]);
    expect((await openStream("ana")).status).toBe(503);
    reopenBuddyStreamsForTests();
    expect((await openStream("ana", { query: "?again=1" })).status).toBe(200);
    expect(buddyHealth(ORG)).toMatchObject({ openStreams: 1 });
    expect(buddyHealth(ORG).minutes.at(-1)!.reconnects).toBeGreaterThanOrEqual(1);
  });
});

describe("typing and online status", () => {
  const look = (who: Who, streamId: string, chatIds: number[], people: Who[]) => call(who, "post", "/stream/view", { streamId, chatIds, userIds: people.map((p) => ids[p]) });
  const type = (who: Who, chatId: number) => call(who, "post", "/stream/typing", { chatId });

  it("typing goes to people of the chat who have it open, and is not repeated within three seconds", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const [ben, cara, zed] = [await openStream("ben"), await openStream("cara"), await openStream("zed")];
    await look("ben", ben.readyId(), [chatId], []).expect(204);
    // Somebody who names a chat they are not in.
    await look("zed", zed.readyId(), [chatId], []).expect(204);
    await type("ana", chatId).expect(204);
    await type("ana", chatId).expect(204);
    await ben.until(`typing ${chatId} ana`);
    await settle();
    expect(ben.got()).toEqual([`typing ${chatId} ana`]);
    expect([...cara.got(), ...zed.got()]).toEqual([]);
    await type("zed", chatId).expect(404);
    expect(await tenant.buddyEvent.count({ where: { kind: "typing" } })).toBe(0);
  });

  it("online: people of my chats, and nobody else", async () => {
    await group("ana", ["ben", "cara"]);
    const ana = await openStream("ana");
    await look("ana", ana.readyId(), [], ["ben", "cara", "zed", "sup"]).expect(204);
    await openStream("zed");
    const ben = await openStream("ben");
    await ana.until("online ben");
    await openStream("cara");
    await ana.until("online ben cara");
    ben.close();
    await settle();
    // A short break is not leaving.
    expect(ana.got()).toEqual(["online ben", "online ben cara"]);
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now + 16_000);
    await ana.until("online cara");
  });

  it("a block hides both from both, at once, and says nothing", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const [ana, ben] = [await openStream("ana"), await openStream("ben")];
    await look("ana", ana.readyId(), [chatId], ["ben", "cara"]).expect(204);
    await look("ben", ben.readyId(), [chatId], ["ana", "cara"]).expect(204);
    await ana.until("online ben");
    await ben.until("online ana");
    await contact("ana", "ben", "BLOCK").expect(200);
    await ana.until("online");
    await ben.until("online");
    await type("ana", chatId).expect(204);
    await type("ben", chatId).expect(204);
    await settle();
    expect([...ana.got(), ...ben.got()].filter((l) => l.startsWith("typing"))).toEqual([]);
    expect(ben.got()).toEqual(["online ana", "online"]);
    // Asked for again, the answer stays the same.
    await look("ben", ben.readyId(), [chatId], ["ana"]).expect(204);
    await settle();
    expect(ben.got()).toEqual(["online ana", "online"]);
  });

  it("is off when the workspace switched it off, and in large groups nobody sees who types", async () => {
    const chatId = await group("ana", ["ben"]);
    await settings({ onlineStatus: false });
    const ben = await openStream("ben");
    expect(ben.events[0]).toMatchObject({ presence: false });
    await look("ben", ben.readyId(), [chatId], ["ana"]).expect(204);
    await openStream("ana");
    await type("ana", chatId).expect(204);
    await settle();
    expect(ben.got()).toEqual([]);
    await settings();
    const again = await openStream("ben");
    await look("ben", again.readyId(), [chatId], []).expect(204);
    await tenant.buddyChatMember.createMany({ data: Array.from({ length: 49 }, (_, i) => ({ chatId, userId: `invented-${i}` })) });
    await type("ana", chatId).expect(204);
    await settle();
    expect(again.got()).toEqual([]);
  });

  it("a view belongs to one's own open connection", async () => {
    const ben = await openStream("ben");
    expect((await look("ana", ben.readyId(), [], [])).body.code).toBe("BUDDY_STREAM_GONE");
  });
});

describe("catching up", () => {
  const catchUp = (who: Who, chats: { chatId: number; changeSeq: number }[]) => call(who, "post", "/catch-up", { chats });

  it("tells what changed in every chat, once each, and which chats are closed", async () => {
    const [one, two, left, still] = [await group("ana", ["ben"]), await group("ana", ["ben"], { name: "Second" }), await group("ana", ["ben"]), await group("ana", ["ben"])];
    const foreign = await group("ana", ["cara"]);
    const known = new Map(await Promise.all([one, two, left, still].map(async (id) => [id, (await view("ben", id)).changeSeq] as const)));
    const edited = await sent("ana", one, "First");
    await call("ana", "patch", `/chats/${one}/messages/${edited.seq}`, { html: "<p>First, changed</p>" }).expect(200);
    const second = await sent("ana", two, "Second");
    await sent("ana", foreign, "Not for Ben");
    await call("ana", "delete", `/chats/${left}/members/${ids.ben}`).expect(200);
    const { body } = await catchUp("ben", [...[...known].map(([chatId, changeSeq]) => ({ chatId, changeSeq })), { chatId: foreign, changeSeq: 0 }, { chatId: 2147483000, changeSeq: 0 }]).expect(200);
    const seen = Object.fromEntries(body.chats.map((c: { chatId: number; messages: { seq: number; html: string }[]; more: boolean }) => [c.chatId, [c.messages.map((m) => m.html), c.more]]));
    expect(seen).toEqual({ [one]: [["<p>First, changed</p>"], false], [two]: [[second.html], false] });
    expect(body.closed.sort()).toEqual([left, foreign, 2147483000].sort());
    expect(body.list.chats.map((c: { id: number }) => c.id).sort()).toEqual([one, two, left, still].sort());
    expect(body.unread.messages).toBe(2);
    expect(JSON.stringify(body)).not.toContain("Not for Ben");
    const next = await catchUp("ben", body.chats.map((c: { chatId: number; changeSeq: number }) => ({ chatId: c.chatId, changeSeq: c.changeSeq }))).expect(200);
    expect(next.body.chats).toEqual([]);
  });

  it("is bounded: one busy chat gives 50 messages and says that there are more", async () => {
    const chatId = await group("ana", ["ben"]);
    const { changeSeq } = await view("ben", chatId);
    for (let i = 0; i < 6; i += 1) await Promise.all(Array.from({ length: 10 }, (_, n) => sent("ana", chatId, `Busy ${i} ${n}`)));
    const { body } = await catchUp("ben", [{ chatId, changeSeq }]).expect(200);
    expect(body.chats[0]).toMatchObject({ chatId, more: true });
    expect(body.chats[0].messages).toHaveLength(50);
    await catchUp("ben", Array.from({ length: 51 }, (_, i) => ({ chatId: i + 1, changeSeq: 0 }))).expect(422);
  });

  it("people who load the same newest messages together share one read, each after their own access", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await sent("ana", chatId, "Popular");
    const client = await appClient();
    const real = client.buddyMessage.findMany.bind(client.buddyMessage);
    const read = vi.spyOn(client.buddyMessage, "findMany").mockImplementation(((args: never) => real(args)) as never);
    const path = `/chats/${chatId}/messages`;
    const answers = await Promise.all([call("ana", "get", path), call("ben", "get", path), call("cara", "get", path), call("zed", "get", path), call("sup", "get", path)]);
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 404, 404]);
    expect(read).toHaveBeenCalledTimes(1);
    // Something new is seen at once.
    await sent("ana", chatId, "Newer");
    expect((await call("ben", "get", path)).body.messages.at(-1).html).toBe("<p>Newer</p>");
  });
});

describe("a person who has blocked you", () => {
  it("can't be added by you, in the words for an account that can't be reached; others can add them, and being there already shows nothing", async () => {
    await contact("ben", "ana", "BLOCK").expect(200);
    const chatId = await group("ana", ["cara"]);
    const refused = await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.ben] });
    const created = await call("ana", "post", "/groups", { name: "Trick", userIds: [ids.ben, ids.cara] });
    await setStatus("zed", "INACTIVE");
    const closed = await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.zed] });
    expect([refused.status, refused.body]).toEqual([closed.status, closed.body]);
    expect([created.status, created.body]).toEqual([closed.status, closed.body]);
    expect(closed.status).toBe(422);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.cara}`, { role: "ADMIN" }).expect(200);
    await call("cara", "post", `/chats/${chatId}/members`, { userIds: [ids.ben] }).expect(200);
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.ben, ids.dev] }).expect(200);
    // The other way round nothing changes: whom you blocked you may add.
    await contact("ana", "sup", "BLOCK").expect(200);
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.sup] }).expect(200);
  });
});
