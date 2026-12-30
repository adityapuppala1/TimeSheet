/** Small parts of Buddy Chat's live connection, without a database. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { notifyAccountWrite, setAccountChangeListener, type AccountChange } from "../../src/config/account-change-hook.js";
import { isBuddyLivePath } from "../../src/middleware/buddy-live-allowance.js";
import { liveEvent } from "../../src/services/buddy/live/room.js";
import { MAX_CACHED_CLIENTS } from "../../src/config/prisma.js";
import { inLine, LINE_MOST, linesOpen } from "../../src/services/buddy/line.js";
import { buddyLiveMost } from "../../src/services/buddy/live/hub.js";
import { inTurns, shared, SHARED_MOST_BYTES, together } from "../../src/services/buddy/shared-read.js";

describe("a write to an account", () => {
  const heard: AccountChange[] = [];
  const told = (...write: [model: "user" | "session", operation: string, args: unknown]) => {
    heard.length = 0;
    setAccountChangeListener((change) => heard.push(change));
    notifyAccountWrite("org", ...write);
    return heard.map(({ userIds, sessionIds, anybody }) => (anybody ? "anybody" : [...userIds, ...sessionIds].join(" ")));
  };
  afterEach(() => setAccountChangeListener(null));

  it("is told when it can end a connection, with the people it names", () => {
    expect(told("user", "update", { where: { id: "u1" }, data: { status: "INACTIVE" } })).toEqual(["u1"]);
    expect(told("user", "updateMany", { where: { id: { in: ["u1", "u2"] } }, data: { accountType: "EXTERNAL" } })).toEqual(["u1 u2"]);
    expect(told("user", "update", { where: { email: "a@example.test" }, data: { role: { connect: { id: "r" } } } })).toEqual(["anybody"]);
    expect(told("user", "delete", { where: { id: "u1" } })).toEqual(["u1"]);
    expect(told("session", "update", { where: { id: "s1" }, data: { revokedAt: new Date() } })).toEqual(["s1"]);
    expect(told("session", "updateMany", { where: { userId: "u1", revokedAt: null }, data: { revokedAt: new Date() } })).toEqual(["u1"]);
    expect(told("session", "deleteMany", {})).toEqual(["anybody"]);
  });

  it("is not told for anything else, and a listener that fails does not fail the write", () => {
    expect(told("user", "update", { where: { id: "u1" }, data: { name: "New", lastLoginAt: new Date() } })).toEqual([]);
    expect(told("session", "update", { where: { id: "s1" }, data: { refreshHash: "x" } })).toEqual([]);
    expect(told("user", "findUnique", { where: { id: "u1" } })).toEqual([]);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setAccountChangeListener(() => {
      throw new Error("no");
    });
    expect(() => notifyAccountWrite("org", "user", "delete", { where: { id: "u1" } })).not.toThrow();
  });
});

describe("reads that are shared", () => {
  it("together: only while the read is on its way, so the next one sees what changed", async () => {
    let value = 1;
    const read = vi.fn(async () => value);
    expect(await Promise.all([together("k", read), together("k", read), together("other", read)])).toEqual([1, 1, 1]);
    expect(read).toHaveBeenCalledTimes(2);
    value = 2;
    expect(await together("k", read)).toBe(2);
    await expect(together("k", () => Promise.reject(new Error("away")))).rejects.toThrow("away");
    expect(await together("k", read)).toBe(2);
  });

  const small = () => 10;
  it("shared: what is kept is limited by its size, and what does not fit still serves everybody who asks meanwhile", async () => {
    vi.useFakeTimers();
    const half = () => SHARED_MOST_BYTES / 2;
    const reads = ["a", "b", "c"].map((name) => vi.fn(async () => name));
    const ask = (i: number) => shared(`size ${i}`, reads[i], half);
    await ask(0);
    await ask(1);
    expect(await Promise.all([ask(2), ask(2)])).toEqual(["c", "c"]);
    expect(reads[2]).toHaveBeenCalledTimes(1);
    for (const i of [0, 1, 2]) await ask(i);
    expect(reads.map((r) => r.mock.calls.length)).toEqual([1, 1, 2]);
    // The room comes back with time.
    await vi.advanceTimersByTimeAsync(2_100);
    await ask(2);
    await ask(2);
    expect(reads[2]).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(2_100);
    vi.useRealTimers();
  });

  it("shared: for a moment longer, and a failed read is not kept", async () => {
    vi.useFakeTimers();
    const read = vi.fn(async () => "rows");
    await shared("s", read, small);
    await shared("s", read, small);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_100);
    await shared("s", read, small);
    expect(read).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    await expect(shared("f", () => Promise.reject(new Error("away")), small)).rejects.toThrow("away");
    await expect(shared("f", async () => "back", small)).resolves.toBe("back");
  });
});

it("only what an open chat asks by itself has the larger allowance", () => {
  for (const path of ["stream", "stream/view", "stream/typing", "catch-up", "chats/12/changes"]) expect(isBuddyLivePath(`/api/buddy/${path}`), path).toBe(true);
  // The pictures of the groups in a list are fetched like small previews.
  for (const path of ["chats/12/picture", "chats/12/picture/22222222-3333-4444-8555-666666666666/preview", "chats/12/files/22222222-3333-4444-8555-666666666666/content"]) expect(isBuddyLivePath(`/api/buddy/${path}`), path).toBe(true);
  for (const path of ["chats/12/picture/x/finish", "groups/people", "", "chats", "chats/12/messages", "chats/12/changes/x", "streams", "../auth/login", "settings"]) expect(isBuddyLivePath(`/api/buddy/${path}`), path).toBe(false);
});

it("an event leaves the server with its known fields only", () => {
  const stored = { kind: "message" as const, chatId: 3, seq: 9, id: 5n, userId: "u1", storedAt: 1, text: "secret" };
  expect(liveEvent(stored)).toEqual({ kind: "message", chatId: 3, seq: 9 });
  expect(liveEvent({ ...stored, kind: "removed" })).toEqual({ kind: "removed", chatId: 3 });
  expect(liveEvent({ ...stored, kind: "contact" })).toEqual({ kind: "contact" });
});

it("in turns: never more than so many at once, first come first served, also after a failure", async () => {
  const turn = inTurns(2, 99);
  let busy = 0;
  let most = 0;
  const order: number[] = [];
  const work = (n: number) =>
    turn("org", async () => {
      busy += 1;
      most = Math.max(most, busy);
      order.push(n);
      await new Promise((resolve) => setTimeout(resolve, 2));
      busy -= 1;
      if (n === 1) throw new Error("no");
    });
  const all = await Promise.allSettled([0, 1, 2, 3, 4, 5, 6].map(work));
  expect(all.filter((r) => r.status === "rejected")).toHaveLength(1);
  expect(order).toEqual([0, 1, 2, 3, 4, 5, 6]);
  expect(most).toBe(2);
});

it("in turns: a workspace fills its own places only, and all of them together stay below the limit of the server", async () => {
  const turn = inTurns(2, 3);
  const [now, most] = [new Map<string, number>(), new Map<string, number>()];
  const add = (name: string, n: number) => {
    now.set(name, (now.get(name) ?? 0) + n);
    most.set(name, Math.max(most.get(name) ?? 0, now.get(name)!));
  };
  const begun: string[] = [];
  const work = (org: string) =>
    turn(org, async () => {
      begun.push(org);
      for (const name of [org, "all"]) add(name, 1);
      await new Promise((resolve) => setTimeout(resolve, 2));
      for (const name of [org, "all"]) add(name, -1);
    });
  await Promise.all([...Array.from({ length: 20 }, () => work("big")), work("small"), work("other")]);
  expect(Object.fromEntries(most)).toEqual({ big: 2, all: 3, small: 1, other: 1 });
  // The two small ones do not wait for the twenty that came before them.
  expect(begun.indexOf("small")).toBeLessThan(4);
  expect(begun.indexOf("other")).toBeLessThan(6);
});

it("in turns, in step: once its places are filled, the next ones begin together when half of them are free", async () => {
  const turn = inTurns(4, 99, true);
  const [begun, finish]: [number[], (() => void)[]] = [[], []];
  const all = Array.from({ length: 8 }, (_, n) =>
    turn("org", () => {
      begun.push(n);
      return new Promise<void>((resolve) => finish.push(resolve));
    })
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  expect(begun).toEqual([0, 1, 2, 3]);
  finish[0]();
  await settle();
  expect(begun).toHaveLength(4);
  finish[1]();
  await settle();
  expect(begun).toEqual([0, 1, 2, 3, 4, 5]);
  for (let i = 2; i < 8; i++) {
    finish[i]();
    await settle();
  }
  await Promise.all(all);
  expect(begun).toHaveLength(8);
});

describe("the line before a chat", () => {
  it("one at a time and in order for one chat, side by side for two, also after a failure", async () => {
    const order: string[] = [];
    const work = (key: string, n: number) =>
      inLine(key, async () => {
        order.push(`${key}${n}`);
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`${key}${n} done`);
        if (n === 1) throw new Error("no");
      });
    await Promise.allSettled([work("a", 1), work("a", 2), work("a", 3), work("b", 1)]);
    expect(order.filter((o) => o.startsWith("a"))).toEqual(["a1", "a1 done", "a2", "a2 done", "a3", "a3 done"]);
    expect(order.indexOf("b1")).toBeLessThan(order.indexOf("a1 done"));
    expect(linesOpen()).toBe(0);
  });
  it("is bounded in length and in time, says BUDDY_BUSY, and who gave up is not in it any more", async () => {
    let finish = () => undefined as void;
    const first = inLine("c", () => new Promise<void>((resolve) => (finish = resolve)));
    const ran = vi.fn(async () => undefined);
    const impatient = inLine("c", ran, 10);
    await expect(impatient).rejects.toMatchObject({ statusCode: 503, code: "BUDDY_BUSY" });
    const waiting = Array.from({ length: LINE_MOST }, () => inLine("c", ran));
    await expect(inLine("c", ran)).rejects.toMatchObject({ code: "BUDDY_BUSY" });
    finish();
    await Promise.all([first, ...waiting]);
    expect(ran).toHaveBeenCalledTimes(LINE_MOST);
    expect(linesOpen()).toBe(0);
  });
});

it("live workspaces leave most database clients to everybody else", () => {
  expect(buddyLiveMost.rooms).toBe(25);
  expect(buddyLiveMost.rooms).toBeLessThanOrEqual(MAX_CACHED_CLIENTS / 2);
});
