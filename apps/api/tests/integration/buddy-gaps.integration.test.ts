/** What people show of themselves in Buddy Chat, and stickers: read receipts both ways, status from leave and the shift plan, away, and what a sticker is
 *  to everything that reads messages. Invented people only. */
import { randomUUID } from "node:crypto";
import type { BuddyPersonStatus, BuddyReportView, BuddyStickerId } from "@timesheet/shared";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { buddyReader } from "../../src/services/buddy/gate.js";
import { closeBuddyStreams, hearCommits, reopenBuddyStreamsForTests } from "../../src/services/buddy/live/hub.js";
import { forgetStatus, STATUS_KEPT_MS, statusOfPeople } from "../../src/services/buddy/status.js";
import { buddyEraseItems, buddyForExport, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { appClient, call, closeWorld, contact, denyRole, direct, events, freshChats, group, ids, inOrg, lastEvent, list, messages, openWorld, ORG, putInPlan, sent, setAccount, setStatus, settings, tenant, view, type Who } from "../helpers/buddy-world.js";
import { search } from "../helpers/buddy-search-world.js";
import { closeAll, listen, openStream, server, settle } from "../helpers/buddy-streams.js";

const everybody = () => ({ userId: { in: Object.values(ids) } });
const shifts: string[] = [];
let leaveTypeId = "";
let attendance: { attendanceEnabled: boolean; leaveEnabled: boolean } | null = null;
let plan: { attendanceEnabled: boolean; leaveManagementEnabled: boolean };

const modules = async (on: { attendanceEnabled?: boolean; leaveEnabled?: boolean }) => tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, update: on, create: { id: "global", ...on } });
const sell = async (on: { attendanceEnabled?: boolean; leaveManagementEnabled?: boolean }) => {
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: on });
  clearModuleRulesFor(ORG);
};

beforeAll(async () => {
  await openWorld();
  await listen();
  attendance = await tenant.globalAttendanceSettings.findUnique({ where: { id: "global" }, select: { attendanceEnabled: true, leaveEnabled: true } });
  plan = await controlPrisma.planTierLimit.findUniqueOrThrow({ where: { tier: "TEAM" }, select: { attendanceEnabled: true, leaveManagementEnabled: true } });
  leaveTypeId = (await tenant.leaveType.create({ data: { code: `T${Date.now().toString(36)}`.toUpperCase().slice(0, 20), name: "Secret kind of leave", enabled: true }, select: { id: true } })).id;
  await tenant.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { timezone: "UTC" } });
});
beforeEach(async () => {
  reopenBuddyStreamsForTests();
  await freshChats();
  await tenant.leaveRequest.deleteMany({ where: everybody() });
  await tenant.attendanceShiftAssignment.deleteMany({ where: everybody() });
  await tenant.attendanceRosterDay.deleteMany({ where: everybody() });
  await modules({ attendanceEnabled: true, leaveEnabled: true });
  await sell({ attendanceEnabled: true, leaveManagementEnabled: true });
  forgetStatus();
});
afterEach(() => {
  closeAll();
  hearCommits();
});
afterAll(async () => {
  closeBuddyStreams();
  server.close();
  await tenant.leaveRequest.deleteMany({ where: { leaveTypeId } });
  await tenant.leaveType.delete({ where: { id: leaveTypeId } });
  await tenant.attendanceShift.deleteMany({ where: { id: { in: shifts } } });
  await modules(attendance ?? { attendanceEnabled: false, leaveEnabled: false });
  await sell(plan);
  await closeWorld();
});

const choose = (who: Who, body: object) => call(who, "put", "/choices", body).expect(200);
const read = (who: Who, chatId: number, seq: number) => call(who, "put", `/chats/${chatId}/read`, { seq }).expect(200);
const reads = async (who: Who, chatId: number): Promise<string[]> => ((await call(who, "get", `/chats/${chatId}/reads`).expect(200)).body.reads as { userId: string }[]).map((r) => r.userId).sort();
const countOf = async (who: Who, chatId: number, seq: number) => (await messages(who, chatId)).messages.find((m) => m.seq === seq)!.readCount;

describe("who hides what they have read", () => {
  it("is not counted and not named for others, and doesn't see it of them either", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const { seq } = await sent("ana", chatId, "Lunch at one?");
    await read("ben", chatId, seq);
    await read("cara", chatId, seq);
    expect(await countOf("ana", chatId, seq)).toBe(2);
    await choose("ben", { hideReads: true });
    expect(await countOf("ana", chatId, seq)).toBe(1);
    expect(await reads("ana", chatId)).toEqual([ids.ana, ids.cara].sort());
    // The other way round.
    const mine = await sent("ben", chatId, "Yes");
    expect(mine.readCount).toBeNull();
    await read("ana", chatId, mine.seq);
    expect(await countOf("ben", chatId, mine.seq)).toBeNull();
    expect(await reads("ben", chatId)).toEqual([]);
    expect((await view("ben", chatId)).readNames).toBe(false);
    expect((await view("ana", chatId)).readNames).toBe(true);
    // What they have read still counts for their own badge.
    expect((await list("ben")).chats.find((c) => c.id === chatId)?.unread).toBe(0);
  });
  it("of the people in the chat only, whoever else hides theirs", async () => {
    const asked: string[][] = [];
    const chatId = await group("ana", ["ben"]);
    const { seq } = await sent("ana", chatId, "Hello");
    await read("ben", chatId, seq);
    await choose("cara", { hideReads: true });
    await inOrg(async () => {
      const { buddyPersonChoice } = await appClient();
      const real = buddyPersonChoice.findMany.bind(buddyPersonChoice);
      const spy = vi.spyOn(buddyPersonChoice, "findMany").mockImplementation(((args: { where: { userId?: { in: string[] } } }) => {
        asked.push(args.where.userId?.in ?? ["everybody"]);
        return real(args as never);
      }) as never);
      try {
        expect(await reads("ana", chatId)).toEqual([ids.ana, ids.ben].sort());
        expect(await countOf("ana", chatId, seq)).toBe(1);
      } finally {
        spy.mockRestore();
      }
    });
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked.flat())).toEqual(new Set([ids.ana, ids.ben]));
  });
  it("nobody is told that they do: no answer to anybody else names it", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = await sent("ana", chatId, "Hello");
    await choose("ben", { hideReads: true, hideStatus: true });
    await read("ben", chatId, seq);
    for (const path of [`/chats/${chatId}`, `/chats/${chatId}/messages`, `/chats/${chatId}/reads`, `/chats/${chatId}/members`, "/chats", "/choices"]) {
      const { body } = await call("ana", "get", path).expect(200);
      const others = path === "/choices" ? { ...body, choices: null } : body;
      expect(JSON.stringify(others), path).not.toMatch(/hide|hidden/i);
    }
    // The same as a message that nobody has read yet.
    expect(await countOf("ana", chatId, seq)).toBe(0);
  });
  it("causes no event for others, and gets none about them", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const { seq } = await sent("ana", chatId, "Hello");
    await choose("ben", { hideReads: true });
    const [ana, ben] = [await openStream("ana"), await openStream("ben")];
    const before = await lastEvent();
    await read("ben", chatId, seq);
    expect(await events(chatId, before)).toEqual([`read ben ${seq}`]);
    await read("cara", chatId, seq);
    await ana.until(`receipt ${chatId} ${seq}`);
    await settle();
    expect(ana.got().filter((line) => line.startsWith("receipt"))).toHaveLength(1);
    expect(ben.got().filter((line) => line.startsWith("receipt"))).toEqual([]);
  });
  it("sees them again when they show theirs, and the workspace's switch goes before", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const { seq } = await sent("ben", chatId, "Hello");
    await read("cara", chatId, seq);
    await choose("ben", { hideReads: true });
    await choose("ben", { hideReads: false });
    expect(await countOf("ben", chatId, seq)).toBe(1);
    expect((await call("ben", "get", "/choices")).body.workspace).toMatchObject({ readReceipts: true, onlineStatus: true });
    await settings({ readReceipts: false, onlineStatus: false });
    expect(await countOf("ben", chatId, seq)).toBeNull();
    expect((await call("ben", "get", "/choices")).body.workspace).toMatchObject({ readReceipts: false, onlineStatus: false });
  });
});

/** A Monday, at noon. */
const NOON = new Date("2027-02-01T12:00:00Z");
const on = (day: string) => new Date(`${day}T00:00:00Z`);
const leave = (who: Who, from: string, to: string, over: object = {}) =>
  tenant.leaveRequest.create({ data: { userId: ids[who], leaveTypeId, startDate: on(from), endDate: on(to), days: 1, leaveYear: 2027, status: "APPROVED", reason: "Secret reason", ...over }, select: { id: true } });
async function shift(who: Who, startMinute: number, endMinute: number, workingDays = [1, 2, 3, 4, 5]) {
  const { id } = await tenant.attendanceShift.create({ data: { name: `Gaps ${randomUUID()}`, startMinute, endMinute, workingDays }, select: { id: true } });
  shifts.push(id);
  await tenant.attendanceShiftAssignment.create({ data: { shiftId: id, userId: ids[who], effectiveFrom: on("2027-01-01") }, select: { id: true } });
}
/** What this person learns about others, by name. */
async function standing(who: Who, others: Who[], now = NOON): Promise<Partial<Record<Who, Omit<BuddyPersonStatus, "userId">>>> {
  forgetStatus();
  const { people } = await inOrg(async () => statusOfPeople(await buddyReader({ id: ids[who], role: "EMPLOYEE" }), { userIds: others.map((o) => ids[o]) }, now));
  const names = Object.fromEntries(Object.entries(ids).map(([name, id]) => [id, name]));
  return Object.fromEntries(people.map(({ userId, ...rest }) => [names[userId], rest]));
}

/** A chat of two in which the other person has written. */
async function met(who: Who, other: Who): Promise<number> {
  const chatId = await direct(who, other);
  await sent(other, chatId, "Good morning");
  return chatId;
}
/** A group in which everybody has written. */
async function talking(who: Who, others: Who[]): Promise<number> {
  const chatId = await group(who, others);
  for (const other of others) await sent(other, chatId, "Good morning");
  return chatId;
}

describe("on leave", () => {
  it("says the day somebody is back, over weekends and leave that follows, and nothing else about it", async () => {
    await met("ana", "ben");
    await leave("ben", "2027-01-28", "2027-02-03");
    expect(await standing("ana", ["ben"])).toEqual({ ben: { state: "LEAVE", until: "2027-02-04" } });
    await leave("ben", "2027-02-04", "2027-02-05");
    expect(await standing("ana", ["ben"])).toEqual({ ben: { state: "LEAVE", until: "2027-02-08" } });
    await tenant.leaveRequest.deleteMany({ where: { userId: ids.ben } });
    // Over HTTP, today. Nobody learns the kind or the reason.
    const today = new Date().toISOString().slice(0, 10);
    await leave("ben", today, today);
    forgetStatus();
    const { body, text } = await call("ana", "post", "/people/status", { userIds: [ids.ben] }).expect(200);
    expect(body.people).toEqual([{ userId: ids.ben, state: "LEAVE", until: expect.stringMatching(/^\d{4}-\d\d-\d\d$/) }]);
    expect(text).not.toMatch(/secret/i);
  });
  it("of a long absence only that it is one", async () => {
    await met("ana", "ben");
    await leave("ben", "2027-01-04", "2027-07-30");
    expect(await standing("ana", ["ben"])).toEqual({ ben: { state: "LEAVE", until: null } });
  });
  it("nothing of a half day, a request that is not approved, or leave that begins tomorrow or ended", async () => {
    await met("ana", "ben");
    for (const [from, to, over] of [
      ["2027-02-01", "2027-02-01", { startHalf: "FIRST_HALF", endHalf: "FIRST_HALF" }],
      ["2027-02-01", "2027-02-03", { startHalf: "SECOND_HALF" }],
      ["2027-02-01", "2027-02-01", { status: "PENDING" }],
      ["2027-02-01", "2027-02-01", { status: "REJECTED" }],
      ["2027-02-01", "2027-02-01", { status: "CANCELLED" }],
      ["2027-02-02", "2027-02-05", {}],
      ["2027-01-25", "2027-01-31", {}]
    ] as const) {
      await tenant.leaveRequest.deleteMany({ where: { userId: ids.ben } });
      await leave("ben", from, to, over);
      expect(await standing("ana", ["ben"]), `${from} ${to} ${JSON.stringify(over)}`).toEqual({});
    }
  });
});

describe("shift ended", () => {
  it("from the end of a planned shift on a working day, and nothing before it", async () => {
    await met("ana", "ben");
    await shift("ben", 360, 660);
    expect(await standing("ana", ["ben"])).toEqual({ ben: { state: "SHIFT_ENDED" } });
    expect(await standing("ana", ["ben"], new Date("2027-02-01T10:59:00Z"))).toEqual({});
    expect(await standing("ana", ["ben"], new Date("2027-02-01T03:00:00Z"))).toEqual({});
    // A Sunday.
    expect(await standing("ana", ["ben"], new Date("2027-01-31T12:00:00Z"))).toEqual({});
  });
  it("never for somebody without a plan, whatever they punched", async () => {
    await met("ana", "ben");
    await tenant.attendanceRecord.create({ data: { userId: ids.ben, workDate: on("2027-02-01"), punchInAt: new Date("2027-02-01T06:00:00Z"), punchOutAt: new Date("2027-02-01T09:00:00Z"), source: "WEB" }, select: { id: true } });
    try {
      expect(await standing("ana", ["ben"])).toEqual({});
      // Somebody who went home early is not given away either.
      await shift("ben", 360, 1_080);
      expect(await standing("ana", ["ben"])).toEqual({});
    } finally {
      await tenant.attendanceRecord.deleteMany({ where: { userId: ids.ben } });
    }
  });
  it("of a night shift in the morning after it, until the next one begins", async () => {
    await met("ana", "ben");
    // 22:00 to 06:00, from Monday to Friday.
    await shift("ben", 1_320, 360);
    const at = (time: string) => standing("ana", ["ben"], new Date(time));
    const ENDED = { ben: { state: "SHIFT_ENDED" } };
    expect(await at("2027-02-02T05:59:00Z")).toEqual({});
    expect(await at("2027-02-02T06:01:00Z")).toEqual(ENDED);
    expect(await at("2027-02-02T21:59:00Z")).toEqual(ENDED);
    expect(await at("2027-02-02T22:01:00Z")).toEqual({});
    // Before the first night, and in the middle of the weekend.
    expect(await at("2027-02-01T12:00:00Z")).toEqual({});
    expect(await at("2027-02-06T07:00:00Z")).toEqual(ENDED);
    expect(await at("2027-02-07T07:00:00Z")).toEqual({});
    // On leave from Wednesday: they are still at work in the night to it. The night they were off has no end.
    await leave("ben", "2027-02-03", "2027-02-03");
    expect(await at("2027-02-03T05:00:00Z")).toEqual({});
    expect(await at("2027-02-03T07:00:00Z")).toEqual({ ben: { state: "LEAVE", until: "2027-02-04" } });
    expect(await at("2027-02-04T07:00:00Z")).toEqual({});
  });
  it("goes behind leave", async () => {
    await met("ana", "ben");
    await shift("ben", 360, 660);
    await leave("ben", "2027-02-01", "2027-02-01");
    expect(await standing("ana", ["ben"])).toEqual({ ben: { state: "LEAVE", until: "2027-02-02" } });
  });
});

describe("who learns it", () => {
  const away = async () => {
    await shift("ben", 360, 660);
    await leave("cara", "2027-02-01", "2027-02-01");
  };
  const BOTH = { ben: { state: "SHIFT_ENDED" }, cara: { state: "LEAVE", until: "2027-02-02" } };

  it("people one has written to, and buddies; not somebody who only opened a chat or put them into a group", async () => {
    await away();
    const chatId = await direct("ana", "ben");
    await sent("ana", chatId, "Anybody there?");
    await group("ana", ["ben", "cara"]);
    expect(await standing("ana", ["ben", "cara"])).toEqual({});
    // Ben answers: that is his to do. Cara becomes a buddy.
    await sent("ben", chatId, "Yes");
    await contact("ana", "cara", "INVITE").expect(200);
    expect(await standing("ana", ["ben", "cara"])).toEqual({ ben: BOTH.ben });
    await contact("cara", "ana", "ACCEPT").expect(200);
    expect(await standing("ana", ["ben", "cara"])).toEqual(BOTH);
  });
  it("in a group once they have written there, and no more after one of the two has left it", async () => {
    await away();
    const chatId = await group("ana", ["ben", "cara", "zed"]);
    await sent("ben", chatId, "Good morning");
    expect(await standing("ana", ["ben", "cara"])).toEqual({ ben: BOTH.ben });
    expect(await standing("zed", ["ben", "cara"])).toEqual({ ben: BOTH.ben });
    await call("zed", "post", `/chats/${chatId}/leave`, {}).expect(200);
    expect(await standing("zed", ["ben"])).toEqual({});
    await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    expect(await standing("ana", ["ben"])).toEqual({});
  });
  it("not of somebody who can't use Buddy Chat any more, and so can't hide it either", async () => {
    await talking("ana", ["ben", "cara"]);
    await away();
    expect(await standing("ana", ["ben", "cara"])).toEqual(BOTH);
    await setStatus("ben", "INACTIVE");
    await setAccount("cara", "EXTERNAL");
    expect(await standing("ana", ["ben", "cara"])).toEqual({});
    await setStatus("ben", "ACTIVE");
    await setAccount("cara", "EMPLOYEE");
    expect(await standing("ana", ["ben", "cara"])).toEqual(BOTH);
    // A role without the module: only ben and cara have it here, so that ana may go on asking.
    const { roleId } = await tenant.user.findUniqueOrThrow({ where: { id: ids.dev }, select: { roleId: true } });
    const before = await tenant.user.findUniqueOrThrow({ where: { id: ids.ben }, select: { roleId: true } });
    await tenant.user.updateMany({ where: { id: { in: [ids.ben, ids.cara] } }, data: { roleId } });
    await denyRole("MANAGER");
    try {
      expect(await standing("ana", ["ben", "cara"])).toEqual({});
    } finally {
      await tenant.user.updateMany({ where: { id: { in: [ids.ben, ids.cara] } }, data: before });
    }
  });
  it("people who share a chat, and buddies; nobody else, not even a super admin, and nobody across a block", async () => {
    await talking("ana", ["ben", "cara"]);
    await away();
    expect(await standing("ana", ["ben", "cara"])).toEqual(BOTH);
    expect(await standing("zed", ["ben", "cara"])).toEqual({});
    expect(await standing("sup", ["ben", "cara"])).toEqual({});
    await contact("ben", "ana", "BLOCK").expect(200);
    expect(await standing("ana", ["ben", "cara"])).toEqual({ cara: BOTH.cara });
  });
  it("not of somebody who hides it, at once; they still see others'", async () => {
    const chatId = await talking("ana", ["ben", "cara"]);
    await away();
    await choose("ben", { hideStatus: true });
    expect(await standing("ana", ["ben", "cara"])).toEqual({ cara: BOTH.cara });
    expect(await standing("ben", ["cara"])).toEqual({ cara: BOTH.cara });
    // Kept in memory from before: hiding goes before that.
    await inOrg(async () => {
      const ana = await buddyReader({ id: ids.ana, role: "EMPLOYEE" });
      forgetStatus();
      expect((await statusOfPeople(ana, { userIds: [ids.cara] }, NOON)).people).toHaveLength(1);
      await choose("cara", { hideStatus: true });
      expect((await statusOfPeople(ana, { userIds: [ids.cara] }, NOON)).people).toEqual([]);
    });
    expect(chatId).toBeGreaterThan(0);
  });
  it("not where the workspace has no online status, no leave or no attendance, in its settings or its plan", async () => {
    await talking("ana", ["ben", "cara"]);
    await away();
    await modules({ leaveEnabled: false });
    expect(await standing("ana", ["ben", "cara"])).toEqual({ ben: BOTH.ben });
    await modules({ leaveEnabled: true, attendanceEnabled: false });
    expect(await standing("ana", ["ben", "cara"])).toEqual({ cara: BOTH.cara });
    await modules({ attendanceEnabled: true });
    await sell({ leaveManagementEnabled: false });
    expect(await standing("ana", ["ben", "cara"])).toEqual({ ben: BOTH.ben });
    await sell({ leaveManagementEnabled: true, attendanceEnabled: false });
    expect(await standing("ana", ["ben", "cara"])).toEqual({ cara: BOTH.cara });
    await sell({ attendanceEnabled: true });
    expect(await standing("ana", ["ben", "cara"])).toEqual(BOTH);
    await settings({ onlineStatus: false });
    expect(await standing("ana", ["ben", "cara"])).toEqual({});
    await settings();
    // Out of the plan, chats are only read.
    await putInPlan(false);
    expect(await standing("ana", ["ben", "cara"])).toEqual({});
  });
  it("what is kept for a moment holds for one workspace, and never against a module that was switched off, hiding or a block", async () => {
    await talking("ana", ["ben", "cara"]);
    await away();
    await inOrg(async () => {
      const ana = await buddyReader({ id: ids.ana, role: "EMPLOYEE" });
      const ask = async (caller = ana, now = NOON) => (await statusOfPeople(caller, { userIds: [ids.ben, ids.cara] }, now)).people.map((p) => p.state).sort();
      forgetStatus();
      expect(await ask()).toEqual(["LEAVE", "SHIFT_ENDED"]);
      await modules({ leaveEnabled: false });
      expect(await ask()).toEqual(["SHIFT_ENDED"]);
      await modules({ leaveEnabled: true, attendanceEnabled: false });
      expect(await ask()).toEqual(["LEAVE"]);
      await modules({ attendanceEnabled: true });
      await contact("ben", "ana", "BLOCK").expect(200);
      expect(await ask()).toEqual(["LEAVE"]);
      // Cancelled: another workspace has nothing kept, and this one not for longer than the minute.
      await tenant.leaveRequest.updateMany({ where: { userId: ids.cara }, data: { status: "CANCELLED" } });
      expect(await ask({ ...ana, orgId: `${ORG}-elsewhere` })).toEqual([]);
      expect(await ask()).toEqual(["LEAVE"]);
      expect(await ask(ana, new Date(NOON.getTime() + STATUS_KEPT_MS))).toEqual([]);
    });
  });
  it("asks once for everybody who wants to know the same at the same time", async () => {
    await talking("ana", ["ben", "cara"]);
    await away();
    await inOrg(async () => {
      const ana = await buddyReader({ id: ids.ana, role: "EMPLOYEE" });
      forgetStatus();
      const spy = vi.spyOn(await import("../../src/services/leave-query.service.js"), "loadApprovedLeave");
      const ask = () => statusOfPeople(ana, { userIds: [ids.ben, ids.cara] }, NOON);
      const answers = await Promise.all(Array.from({ length: 8 }, ask));
      expect(answers.every((a) => a.people.length === 2)).toBe(true);
      expect(spy.mock.calls.length).toBeLessThanOrEqual(1);
    });
  });
  it("a person may ask this 300 times a minute", async () => {
    const answers = [];
    for (let i = 0; i < 301; i += 1) answers.push((await call("ana", "post", "/people/status", { userIds: [] })).status);
    expect([new Set(answers.slice(0, 300)), answers[300]]).toEqual([new Set([200]), 429]);
  });
  it("a hundred people at most, and only for somebody who may use Buddy Chat", async () => {
    const asking = async (body: object) => (await call("ana", "post", "/people/status", body)).status;
    expect(await asking({ userIds: Array.from({ length: 101 }, (_, i) => `u-${i}`) })).toBe(422);
    expect(await asking({ userIds: [ids.ben], everybody: true })).toBe(422);
  });
});

describe("away and hidden, live", () => {
  const look = (who: Who, streamId: string, people: Who[], over: object = {}) => call(who, "post", "/stream/view", { streamId, chatIds: [], userIds: people.map((p) => ids[p]), ...over }).expect(204);

  it("away when every window of theirs is idle, and back with the first one that is used", async () => {
    await met("ana", "ben");
    const ana = await openStream("ana");
    await look("ana", ana.readyId(), ["ben"]);
    const [one, two] = [await openStream("ben"), await openStream("ben")];
    await ana.until("online ben");
    const last = () => ana.events.filter((e) => e.kind === "online").at(-1);
    await look("ben", one.readyId(), [], { idle: true });
    await settle();
    expect(last()).toEqual({ kind: "online", userIds: [ids.ben] });
    await look("ben", two.readyId(), [], { idle: true });
    await vi.waitFor(() => expect(last()).toEqual({ kind: "online", userIds: [ids.ben], away: [ids.ben] }), 4_000);
    await look("ben", one.readyId(), []);
    await vi.waitFor(() => expect(last()).toEqual({ kind: "online", userIds: [ids.ben] }), 4_000);
  });
  it("a group says who is in it, so that they can be asked about, as long as they are not too many", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    expect((await view("ana", chatId)).memberIds.sort()).toEqual([ids.ana, ids.ben, ids.cara].sort());
    await call("ben", "post", `/chats/${chatId}/leave`, {}).expect(200);
    expect((await view("ben", chatId)).memberIds).toEqual([]);
    expect((await view("ana", await direct("ana", "cara"))).memberIds).toEqual([]);
  });
  it("in a chat of two only once the other person has written; in a group at once", async () => {
    const chatId = await direct("ana", "ben");
    await sent("ana", chatId, "Hello?");
    await group("ana", ["cara"]);
    const ana = await openStream("ana");
    await look("ana", ana.readyId(), ["ben", "cara"]);
    await openStream("ben");
    await openStream("cara");
    await ana.until("online cara");
    await settle();
    expect(ana.got()).not.toContain("online ben,cara");
    await sent("ben", chatId, "Yes?");
    const last = () => ana.events.filter((e) => e.kind === "online").at(-1);
    await vi.waitFor(() => expect(last()).toEqual({ kind: "online", userIds: [ids.ben, ids.cara] }), 4_000);
  });
  it("who hides their status goes from the list at once, and nobody sees them type", async () => {
    const chatId = await met("ana", "ben");
    const ana = await openStream("ana");
    await call("ana", "post", "/stream/view", { streamId: ana.readyId(), chatIds: [chatId], userIds: [ids.ben] }).expect(204);
    await openStream("ben");
    await ana.until("online ben");
    await choose("ben", { hideStatus: true });
    await ana.until("online");
    await call("ben", "post", "/stream/typing", { chatId }).expect(204);
    await settle();
    expect(ana.got()).toEqual(["online ben", "online"]);
  });
});

const sticker = (who: Who, chatId: number, id: string, over: object = {}) => call(who, "post", `/chats/${chatId}/messages`, { clientId: randomUUID(), html: "", sticker: id, ...over });

describe("a sticker", () => {
  it("is taken from the list only, and only while they are switched on", async () => {
    const chatId = await direct("ana", "ben");
    const { message } = (await sticker("ana", chatId, "thank-you").expect(201)).body;
    expect(message).toMatchObject({ kind: "TEXT", sticker: "thank-you", html: "<p>Sticker: Thank you</p>" });
    await sticker("ana", chatId, "smile").expect(422);
    await sticker("ana", chatId, "yes", { html: "<p>Hi</p>" }).expect(422);
    expect((await call("ana", "get", "/status")).body.can.stickers).toBe(true);
    await settings({ stickers: false });
    expect((await sticker("ana", chatId, "yes").expect(403)).body.code).toBe("BUDDY_STICKERS_OFF");
    expect((await call("ana", "get", "/status")).body.can.stickers).toBe(false);
    // Those that were sent stay.
    expect((await messages("ben", chatId)).messages.map((m) => m.sticker)).toEqual(["thank-you"]);
  });
  it("is stored encrypted, like any text", async () => {
    const chatId = await direct("ana", "ben");
    const { message } = (await sticker("ana", chatId, "coffee-break").expect(201)).body;
    const { bodyEnc } = await tenant.buddyMessage.findUniqueOrThrow({ where: { chatId_seq: { chatId, seq: message.seq } }, select: { bodyEnc: true } });
    expect(Buffer.from(bodyEnc!).toString("latin1")).not.toMatch(/coffee|sticker/i);
  });
  it("can be answered, reacted to, forwarded and deleted, and not edited", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = (await sticker("ana", chatId, "good-luck").expect(201)).body.message;
    const answer = await sent("ben", chatId, "Thanks", { replyToSeq: seq });
    expect(answer.reply).toMatchObject({ seq, text: "Sticker: Good luck" });
    expect((await sticker("ben", chatId, "yes", { threadSeq: seq }).expect(201)).body.message).toMatchObject({ threadSeq: seq, sticker: "yes" });
    await call("ben", "put", `/chats/${chatId}/messages/${seq}/reactions`, { emoji: "👍", on: true }).expect(200);
    const other = await direct("ana", "cara");
    const { body } = await call("ana", "post", `/chats/${chatId}/messages/${seq}/forward`, { clientId: randomUUID(), toChatId: other }).expect(201);
    expect(body.message).toMatchObject({ chatId: other, sticker: "good-luck" });
    expect((await call("ana", "patch", `/chats/${chatId}/messages/${seq}`, { html: "<p>Something else</p>" }).expect(409)).body.code).toBe("BUDDY_NOT_CHANGEABLE");
    await call("ana", "delete", `/chats/${chatId}/messages/${seq}`).expect(200);
    const gone = (await messages("ben", chatId)).messages.find((m) => m.seq === seq)!;
    expect([gone.html, gone.sticker, gone.deleted !== null]).toEqual([null, undefined, true]);
  });
  it("can't be forwarded where stickers were switched off meanwhile", async () => {
    const [chatId, other] = [await direct("ana", "ben"), await direct("ana", "cara")];
    const { seq } = (await sticker("ana", chatId, "sorry").expect(201)).body.message;
    await settings({ stickers: false });
    expect((await call("ana", "post", `/chats/${chatId}/messages/${seq}/forward`, { clientId: randomUUID(), toChatId: other }).expect(403)).body.code).toBe("BUDDY_STICKERS_OFF");
  });
  it("is known by its name in the list, the search, a report and one's own download", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = (await sticker("ana", chatId, "high-five").expect(201)).body.message;
    expect(JSON.stringify((await list("ben")).chats[0])).toContain("Sticker: High five");
    expect((await search("ben", "high five")).hits.map((hit) => hit.seq)).toEqual([seq]);
    await call("ben", "post", `/chats/${chatId}/messages/${seq}/report`, { reason: "OTHER" }).expect(201);
    const { id } = await tenant.buddyReport.findFirstOrThrow({ select: { id: true } });
    const report: BuddyReportView = (await call("dev", "get", `/reports/${id}`).expect(200)).body;
    expect(JSON.stringify(report.message)).toContain("Sticker: High five");
    const { rows } = await inOrg(() => buddyForExport("self", ids.ana));
    expect(rows.filter((row) => row.kind !== "Rules accepted").map((row) => row.text)).toEqual(["Sticker: High five"]);
  });
  it("says 'Sent a sticker' in a notice, where text may be shown", async () => {
    const chatId = await direct("ana", "ben");
    const { seq } = (await sticker("ana", chatId, "sorry" satisfies BuddyStickerId).expect(201)).body.message;
    const notice = async () => (await call("ben", "get", `/chats/${chatId}/messages/${seq}/notice`).expect(200)).body.notice;
    await settings({ quietHours: "SEND" });
    expect((await notice()).text).toBeNull();
    await settings({ quietHours: "SEND", showTextInNotifications: true });
    await choose("ben", { showText: true });
    expect((await notice()).text).toBe("Sent a sticker");
  });
});

describe("what somebody chose about themselves", () => {
  it("is in their own download, also without a chat, not in HR's, and goes when they are erased", async () => {
    await choose("zed", { hideReads: true, hideStatus: true });
    const { rows } = await inOrg(() => buddyForExport("self", ids.zed));
    expect(rows.filter((row) => row.kind !== "Rules accepted")).toEqual([{ chat: null, kind: "Your choices", sentAt: null, editedAt: expect.any(String), text: "Notices about messages: yes; Text in notices: no; Notices outside working hours: as the workspace says; Email about missed mentions: yes; Hide what I have read: yes; Hide my status: yes" }]);
    expect((await inOrg(() => buddyForExport("hr", ids.zed))).rows).toEqual([]);
    expect(await tenant.$transaction((tx) => buddyEraseItems(tx, ids.zed))).toHaveLength(1);
    await inOrg(() => tenant.$transaction((tx) => eraseBuddyTx(tx, ids.zed, new Date())));
    expect(await tenant.buddyPersonChoice.count({ where: { userId: ids.zed } })).toBe(0);
  });
});
