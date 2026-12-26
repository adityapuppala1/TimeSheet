/**
 * Programme phase 9, the weekly roster, against REAL MySQL/MariaDB: the throwaway `<db>_test` database of
 * tests/setup/global-setup.integration.ts. Invented people only. What only a real database can prove: the races of the plan (1 to 8 and
 * 10), that a published day reaches every reader of the one shift rule, and that nothing is left after switching off.
 */
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { rosterAddDays, rosterWeekDays, rosterWeekStart, type RosterBoard, type RosterDraftInput } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/attendance-punch.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), isAttendanceOn: async () => true }));
vi.mock("../../src/services/leave-capacity.service.js", async (importOriginal) => ({ ...(await importOriginal<object>()), attendanceOrLeaveOn: async () => true }));
/** The dev box sends REAL email: nothing here may reach a mailer. */
const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; category: string; title: string; body: string }> }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (n: { userId: string; category: string; title: string; body: string }) => {
    sent.list.push(n);
  },
  dispatchTransactional: async () => ({ ok: true, status: "SENT" }),
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: async () => ({ ok: true, status: "SENT" }) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const board = await import("../../src/services/attendance-roster/board.js");
const plan = await import("../../src/services/attendance-roster/plan.js");
const swaps = await import("../../src/services/attendance-roster/swaps.js");
const { clearDaysWithoutTeam, expireRosterSwaps } = await import("../../src/services/attendance-roster/swap-ends.js");
const { rosterImpact, deleteShiftOffRoster } = await import("../../src/services/attendance-roster/switch-off.js");
const { rosterToday, dateOf } = await import("../../src/services/attendance-roster/days.js");
const { saveAttendanceSettings } = await import("../../src/services/settings-save.service.js");
const shifts = await import("../../src/services/attendance-shift.service.js");
const { expectedHoursByDay } = await import("../../src/services/leave-capacity.service.js");
const { eraseRosterTx, rosterEraseItems } = await import("../../src/services/attendance-roster/subject-record.js");
const { computePayrollMonth } = await import("../../src/services/payroll-export.service.js");

const ORG = randomUUID();
const RUN = Date.now().toString(36);
let tenant: PrismaClient;
const who = { hr: "", boss: "", other: "", ana: "", ben: "", cid: "", far: "" };
type Who = keyof typeof who;
const shift = { early: "", late: "", night: "" };
const as = (key: Who) => ({ id: who[key], permissions: key === "hr" ? ["hr:view", "hr:manage"] : [], ip: "127.0.0.1" });
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "attendance-roster-integration");
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );
const refusal = async (p: Promise<unknown>) => {
  const outcome = await settled(p);
  if (outcome.ok) throw new Error("It should have been refused.");
  const { code, statusCode } = outcome.error as { code?: string; statusCode?: number };
  return `${statusCode} ${code}`;
};
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
const winners = (outcomes: Outcome[]) => outcomes.filter((o) => o.ok).length;
const codes = (outcomes: Outcome[]) => outcomes.flatMap((o) => (o.ok ? [] : [(o.error as { code?: string }).code ?? String(o.error)]));

/** Runs `racing` while `lock` holds what they queue on, then lets them go. */
async function race(lock: (tx: Prisma.TransactionClient) => Promise<unknown>, racing: (() => Promise<unknown>)[]): Promise<Outcome[]> {
  let release!: () => void;
  let markHeld!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const held = new Promise<void>((resolve) => (markHeld = resolve));
  const done = tenant.$transaction(
    async (tx) => {
      await lock(tx);
      markHeld();
      await released;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 20_000 }
  );
  await held;
  const outcomes = racing.map((fn) => settled(run(fn)));
  await new Promise((resolve) => setTimeout(resolve, 400));
  release();
  await done;
  return Promise.all(outcomes);
}
const holdTeam = (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT managerId FROM \`AttendanceRosterTeam\` WHERE managerId = ${who.boss} FOR UPDATE`;
const holdSettings = (tx: Prisma.TransactionClient) => tx.$queryRaw`SELECT id FROM \`GlobalAttendanceSettings\` WHERE id = 'global' FOR UPDATE`;

const today = rosterToday(new Date());
/** The Monday after next: all of it is still to come, whatever the day. */
const WEEK = rosterAddDays(rosterWeekStart(today), 14);
const DAYS = rosterWeekDays(WEEK);
type Cells = RosterDraftInput["cells"];
const works = (key: Who, date: string, shiftId: string): Cells[number] => ({ personId: who[key], date, kind: "SHIFT", shiftId });
const off = (key: Who, date: string): Cells[number] => ({ personId: who[key], date, kind: "OFF", shiftId: null });
const usual = (key: Who, date: string): Cells[number] => ({ personId: who[key], date, kind: "USUAL", shiftId: null });
const versionNow = async () => (await tenant.attendanceRosterWeek.findUnique({ where: { managerId_weekStart: { managerId: who.boss, weekStart: dateOf(WEEK) } } }))?.version ?? 0;
const save = async (cells: Cells, key: Who = "boss") => run(async () => plan.saveRosterDraft(as(key), { managerId: who.boss, weekStart: WEEK, version: await versionNow(), cells }));
const act = (version: number) => ({ managerId: who.boss, weekStart: WEEK, version });
async function publish(cells: Cells): Promise<RosterBoard> {
  const { version } = await save(cells);
  return run(() => plan.publishRosterWeek(as("boss"), act(version)));
}
const rowsOf = (key: Who) => tenant.attendanceRosterDay.findMany({ where: { userId: who[key] }, orderBy: { date: "asc" } });
const kindOf = async (key: Who, date: string) => {
  const row = await tenant.attendanceRosterDay.findUnique({ where: { userId_date: { userId: who[key], date: dateOf(date) } } });
  return row === null ? null : (row.shiftId ?? row.kind);
};
const ask = (from: Who, to: Who, date: string, otherDate: string | null = null) => run(() => swaps.askRosterSwap(as(from), { colleagueId: who[to], date, otherDate, note: "Invented note" }));
const told = (key: Who) => sent.list.filter((n) => n.userId === who[key]).map((n) => n.title);
const flush = () => new Promise((resolve) => setTimeout(resolve, 150));

async function clear() {
  await tenant.attendanceRosterSwap.deleteMany({});
  await tenant.attendanceRosterDay.deleteMany({});
  await tenant.attendanceRosterWeek.deleteMany({});
  await tenant.attendanceRosterTeam.deleteMany({});
  await tenant.attendanceShiftAssignment.deleteMany({ where: { userId: { in: Object.values(who) } } });
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
  for (const key of Object.keys(who) as Who[]) {
    who[key] = (await tenant.user.create({ data: { name: `Roster ${key} Test`, email: `roster-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id }, select: { id: true } })).id;
  }
  await tenant.user.updateMany({ where: { id: { in: [who.ana, who.ben, who.cid] } }, data: { managerId: who.boss } });
  await tenant.user.updateMany({ where: { id: who.far }, data: { managerId: who.other } });
  await tenant.user.updateMany({ where: { id: who.boss }, data: { managerId: who.hr } });
  const make = async (name: string, startMinute: number, endMinute: number) =>
    (await tenant.attendanceShift.create({ data: { name: `${name} ${RUN}`, startMinute, endMinute, breakMinutes: 60, graceMinutes: 5, workingDays: [1, 2, 3, 4, 5] }, select: { id: true } })).id;
  Object.assign(shift, { early: await make("Early", 360, 900), late: await make("Late", 840, 1380), night: await make("Night", 1320, 420) });
});
afterAll(async () => {
  if (!tenant) return;
  await clear();
  // Off again: the other files of this suite read the real settings.
  await tenant.globalAttendanceSettings.updateMany({ data: { attendanceEnabled: false, rosterEnabled: false, rosterSwapsEnabled: false } });
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(who) } } });
  await tenant.attendanceShift.deleteMany({ where: { id: { in: Object.values(shift) } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { managerId: null } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await tenant.$disconnect();
});
beforeEach(async () => {
  await flush();
  sent.list = [];
  await clear();
  await tenant.user.updateMany({ where: { id: { in: [who.ana, who.ben, who.cid] } }, data: { managerId: who.boss } });
  const on = { attendanceEnabled: true, rosterEnabled: true, rosterSwapsEnabled: true };
  await tenant.globalAttendanceSettings.upsert({ where: { id: "global" }, update: on, create: { id: "global", ...on } });
});

describe("planning a week", () => {
  it("keeps a draft to who plans, and tells only the people whose days changed", async () => {
    const saved = await save([works("ana", DAYS[0], shift.early), off("ben", DAYS[1])]);
    expect(saved).toMatchObject({ version: 1, hasDraft: true, published: null });
    expect((await run(() => board.getMyRoster(as("ana"), WEEK))).days.every((d) => d.cell === null)).toBe(true);
    expect(sent.list).toEqual([]);
    const done = await run(() => plan.publishRosterWeek(as("boss"), act(saved.version)));
    await flush();
    expect(done).toMatchObject({ version: 2, hasDraft: false });
    expect(await kindOf("ana", DAYS[0])).toBe(shift.early);
    expect(await kindOf("ben", DAYS[1])).toBe("OFF");
    expect([told("ana").length, told("ben").length, told("cid").length]).toEqual([1, 1, 0]);
    expect(JSON.stringify(sent.list.map((n) => [n.title, n.body]))).not.toMatch(/Early|Roster (ana|ben)/);
    // Back to the usual shift: the row goes.
    await publish([usual("ana", DAYS[0])]);
    expect(await rowsOf("ana")).toEqual([]);
  });

  it("offers a swap only on a day with a shift", async () => {
    await publish([works("ana", DAYS[0], shift.early), off("ana", DAYS[1]), works("ben", DAYS[0], shift.late)]);
    const mine = await run(() => board.getMyRoster(as("ana"), WEEK));
    expect(mine.days.filter((d) => d.canSwap).map((d) => d.date)).toEqual([DAYS[0]]);
  });

  it("refuses other managers, days that are over, a stale version, an unknown shift and an unknown team", async () => {
    await save([works("ana", DAYS[0], shift.early)]);
    const body = { ...act(0), cells: [works("ana", DAYS[1], shift.late)] };
    expect(await refusal(run(() => plan.saveRosterDraft(as("boss"), body)))).toBe("409 ROSTER_CHANGED");
    expect(await refusal(run(() => plan.saveRosterDraft(as("other"), { ...body, version: 1 })))).toBe("404 ROSTER_TEAM_NOT_FOUND");
    expect(await refusal(run(() => board.getRosterBoard(as("ana"), { managerId: who.boss, week: WEEK })))).toBe("404 ROSTER_TEAM_NOT_FOUND");
    expect(await refusal(run(() => board.getRosterBoard(as("hr"), { managerId: "nobody-here", week: WEEK })))).toBe("404 ROSTER_TEAM_NOT_FOUND");
    expect(await refusal(save([works("ana", DAYS[1], "no-such-shift")]))).toBe("422 ROSTER_SHIFT_UNKNOWN");
    const thisWeek = rosterWeekStart(today);
    expect(await refusal(run(() => plan.saveRosterDraft(as("boss"), { managerId: who.boss, weekStart: thisWeek, version: 0, cells: [{ ...off("ana", today) }] })))).toBe("409 ROSTER_DAY_LOCKED");
    expect(await refusal(save([works("far", DAYS[1], shift.late)]))).toBe("409 ROSTER_CHANGED");
  });

  it("race 1: two people save the same week, one wins", async () => {
    await save([works("ana", DAYS[0], shift.early)]);
    const body = (day: string) => ({ ...act(1), cells: [works("ana", day, shift.late)] });
    const outcomes = await race(holdTeam, [() => plan.saveRosterDraft(as("boss"), body(DAYS[1])), () => plan.saveRosterDraft(as("hr"), body(DAYS[2]))]);
    expect(winners(outcomes)).toBe(1);
    expect(codes(outcomes)).toEqual(["ROSTER_CHANGED"]);
    expect(await versionNow()).toBe(2);
  });

  it("race 2: publish against publish, and against a late save", async () => {
    await save([works("ana", DAYS[0], shift.early)]);
    const both = await race(holdTeam, [() => plan.publishRosterWeek(as("boss"), act(1)), () => plan.publishRosterWeek(as("hr"), act(1))]);
    expect([winners(both), codes(both)]).toEqual([1, ["ROSTER_CHANGED"]]);
    await flush();
    expect(told("ana")).toHaveLength(1);
    await save([works("ben", DAYS[0], shift.early)]);
    const late = await race(holdTeam, [() => plan.publishRosterWeek(as("boss"), act(3)), () => plan.saveRosterDraft(as("hr"), { ...act(3), cells: [works("cid", DAYS[0], shift.late)] })]);
    expect([winners(late), codes(late)]).toEqual([1, ["ROSTER_CHANGED"]]);
  });

  it("race 6: a shift is deleted while it is published", async () => {
    const id = (await tenant.attendanceShift.create({ data: { name: `Short ${RUN} ${randomUUID().slice(0, 4)}`, startMinute: 600, endMinute: 840, breakMinutes: 0, graceMinutes: 0, workingDays: [1] }, select: { id: true } })).id;
    await save([works("ana", DAYS[0], id)]);
    // The draft alone holds it.
    expect(await refusal(run(() => deleteShiftOffRoster(id)))).toBe("409 SHIFT_ON_ROSTER");
    const outcomes = await race((tx) => tx.$queryRaw`SELECT id FROM \`AttendanceShift\` WHERE id = ${id} FOR UPDATE`, [() => plan.publishRosterWeek(as("boss"), act(1)), () => deleteShiftOffRoster(id)]);
    expect(codes(outcomes)).toEqual(["SHIFT_ON_ROSTER"]);
    expect(await kindOf("ana", DAYS[0])).toBe(id);
    // A past day keeps its own copy and holds nothing back.
    await tenant.attendanceRosterDay.updateMany({ where: { shiftId: id }, data: { date: dateOf(rosterAddDays(today, -3)) } });
    expect(await run(() => deleteShiftOffRoster(id))).toEqual({ draftWeeks: 0, teamNeeds: 0 });
    expect((await rowsOf("ana"))[0]).toMatchObject({ kind: "SHIFT", startMinute: 600 });
  });

  it("a shift can be deleted once only plans nobody can change still name it", async () => {
    const make = async () =>
      (await tenant.attendanceShift.create({ data: { name: `Gone ${RUN} ${randomUUID().slice(0, 4)}`, startMinute: 600, endMinute: 840, breakMinutes: 0, graceMinutes: 0, workingDays: [1] }, select: { id: true } })).id;
    const plannedWith = async (id: string) => {
      await save([works("ana", DAYS[0], id), works("ben", DAYS[0], shift.early)]);
      const { needsVersion } = await run(() => board.getRosterBoard(as("boss"), { managerId: who.boss, week: WEEK }));
      await run(() => plan.saveRosterNeeds(as("boss"), { managerId: who.boss, version: needsVersion, needs: [{ shiftId: id, weekday: 1, people: 2 }, { shiftId: shift.early, weekday: 1, people: 1 }] }));
    };
    const first = await make();
    await plannedWith(first);
    expect(await refusal(run(() => deleteShiftOffRoster(first)))).toBe("409 SHIFT_ON_ROSTER");
    await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { rosterEnabled: false } });
    expect(await run(() => deleteShiftOffRoster(first))).toEqual({ draftWeeks: 1, teamNeeds: 1 });
    // Only that shift left the plans, and a page that is still open has to load again.
    const after = await run(() => board.getRosterBoard(as("boss"), { managerId: who.boss, week: WEEK }));
    expect(after).toMatchObject({ version: 2, needsVersion: 2, needs: [{ shiftId: shift.early, weekday: 1, people: 1 }] });
    expect(after.people.flatMap((p) => p.days.flatMap((d) => (d.draft === null ? [] : [d.draft.shiftId])))).toEqual([shift.early]);
    // On again, but nobody reports to the manager any more.
    await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { rosterEnabled: true } });
    const second = await make();
    await plannedWith(second);
    await tenant.user.updateMany({ where: { managerId: who.boss }, data: { managerId: null } });
    expect(await run(() => deleteShiftOffRoster(second))).toEqual({ draftWeeks: 1, teamNeeds: 1 });
  });

  it("the coming days of somebody who lost their manager end by themselves, and they are told", async () => {
    await tenant.attendanceRosterDay.create({ data: { userId: who.ana, date: dateOf(today), managerId: who.boss, kind: "OFF" } });
    await publish([works("ana", DAYS[0], shift.early), works("ben", DAYS[0], shift.late)]);
    const { id } = await ask("ana", "ben", DAYS[0]);
    expect(await run(() => clearDaysWithoutTeam())).toBe(0);
    await tenant.user.update({ where: { id: who.ana }, data: { managerId: null } });
    await flush();
    sent.list = [];
    expect(await run(() => clearDaysWithoutTeam())).toBe(1);
    expect((await rowsOf("ana")).map((r) => r.date.toISOString().slice(0, 10))).toEqual([today]);
    expect(await kindOf("ben", DAYS[0])).toBe(shift.late);
    expect((await tenant.attendanceRosterSwap.findUniqueOrThrow({ where: { id } })).status).toBe("EXPIRED");
    await flush();
    expect(told("ana").sort()).toEqual(["A swap has ended", "Your roster has changed"]);
    expect(await run(() => clearDaysWithoutTeam())).toBe(0);
  });

  it("a team above 100 people can be read and cleared, not planned, and nobody clears their own days", async () => {
    await publish([works("ana", DAYS[0], shift.early), works("ben", DAYS[1], shift.late)]);
    await ask("ana", "ben", DAYS[0]).catch(() => undefined);
    const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
    const emails = Array.from({ length: 100 }, (_, n) => `roster-large-${n}-${RUN}@integration.test`);
    await tenant.user.createMany({ data: emails.map((email, n) => ({ name: `Large ${n}`, email, passwordHash: "x", status: "ACTIVE" as const, roleId: role.id, managerId: who.boss })) });
    try {
      const read = await run(() => board.getRosterBoard(as("boss"), { managerId: who.boss, week: WEEK }));
      expect([read.people.length, read.tooLarge, read.can]).toEqual([103, true, { edit: false, publish: false, clear: true }]);
      expect(await refusal(save([off("cid", DAYS[2])]))).toBe("422 ROSTER_TEAM_TOO_LARGE");
      expect(await refusal(run(() => plan.clearRosterWeek(as("other"), act(read.version))))).toBe("404 ROSTER_TEAM_NOT_FOUND");
      expect(await refusal(run(() => plan.clearRosterWeek(as("boss"), act(0))))).toBe("409 ROSTER_CHANGED");
      await tenant.attendanceRosterDay.create({ data: { userId: who.cid, date: dateOf(DAYS[2]), managerId: who.boss, kind: "OFF" } });
      await tenant.user.update({ where: { id: who.cid }, data: { managerId: who.boss } });
      await flush();
      sent.list = [];
      const done = await run(() => plan.clearRosterWeek({ ...as("hr"), id: who.cid }, act(read.version)));
      expect(done.can.clear).toBe(false);
      expect([await rowsOf("ana"), await rowsOf("ben"), (await rowsOf("cid")).length]).toEqual([[], [], 1]);
      await flush();
      expect([told("ana"), told("ben"), told("cid")]).toEqual([["Your roster has changed"], ["Your roster has changed"], []]);
    } finally {
      await tenant.user.deleteMany({ where: { email: { in: emails } } });
    }
  });

  it("race 7: somebody moved to another manager between saving and publishing", async () => {
    await save([works("ana", DAYS[0], shift.early), works("ben", DAYS[0], shift.early)]);
    await tenant.user.update({ where: { id: who.ana }, data: { managerId: who.other } });
    expect(await refusal(run(() => plan.publishRosterWeek(as("boss"), act(1))))).toBe("409 ROSTER_CHANGED");
    expect(await kindOf("ben", DAYS[0])).toBeNull();
    // The new version can be published, without the person who left.
    await run(() => plan.publishRosterWeek(as("boss"), act(2)));
    expect([await kindOf("ana", DAYS[0]), await kindOf("ben", DAYS[0])]).toEqual([null, shift.early]);
  });

  it("race 8: a day becomes today while the page is open", async () => {
    await save([works("ana", DAYS[0], shift.early)]);
    const later = () => new Date(`${DAYS[0]}T12:00:00.000Z`);
    expect(await refusal(run(() => plan.publishRosterWeek(as("boss"), act(1), later)))).toBe("409 ROSTER_DAY_LOCKED");
    expect(await rowsOf("ana")).toEqual([]);
  });

  it("race 10: switched off against a publish leaves no day to come, and changes no past day", async () => {
    const past = rosterAddDays(today, -2);
    await tenant.attendanceRosterDay.createMany({ data: [past, today].map((d) => ({ userId: who.ana, date: dateOf(d), managerId: who.boss, kind: "OFF" })) });
    await publish([works("ana", DAYS[0], shift.early), works("ben", DAYS[0], shift.late)]);
    await ask("ana", "ben", DAYS[0]);
    expect(await run(() => rosterImpact())).toEqual({ days: 2, swaps: 1 });
    await save([works("cid", DAYS[1], shift.early)]);
    const version = await versionNow();
    const outcomes = await race(holdSettings, [() => plan.publishRosterWeek(as("boss"), act(version)), () => saveAttendanceSettings(who.hr, { rosterEnabled: false })]);
    expect(outcomes[1].ok).toBe(true);
    if (!outcomes[0].ok) expect(codes(outcomes)).toEqual(["ROSTER_OFF"]);
    expect(await tenant.attendanceRosterDay.count({ where: { date: { gt: dateOf(today) } } })).toBe(0);
    expect((await rowsOf("ana")).map((r) => r.date.toISOString().slice(0, 10))).toEqual([past, today]);
    expect(await tenant.attendanceRosterSwap.count({ where: { status: "EXPIRED" } })).toBe(1);
    await flush();
    expect([told("ana").at(-1), told("ben").at(-1)]).toEqual(["The roster was switched off", "The roster was switched off"]);
    const before = sent.list.length;
    expect(await refusal(save([works("cid", DAYS[1], shift.early)]))).toBe("403 ROSTER_OFF");
    expect((await run(() => board.getRosterStatus(as("ana")))).hasRoster).toBe(true);
    // Saving "off" again, or something else, takes nothing more away.
    await run(() => saveAttendanceSettings(who.hr, { rosterEnabled: false }));
    expect((await rowsOf("ana")).length).toBe(2);
    await flush();
    expect(sent.list).toHaveLength(before);
  });
});

describe("swaps", () => {
  const ready = () => publish([works("ana", DAYS[0], shift.early), works("ben", DAYS[0], shift.late), off("ana", DAYS[1]), works("ben", DAYS[1], shift.early), works("cid", DAYS[0], shift.night)]);

  it("changes both days only after the colleague and the manager", async () => {
    await ready();
    const swap = await ask("ana", "ben", DAYS[0], DAYS[1]);
    expect(await refusal(run(() => swaps.decideRosterSwap(as("boss"), swap.id, { version: 0, approve: true, note: "" })))).toBe("409 ROSTER_CHANGED");
    expect(await refusal(run(() => swaps.answerRosterSwap(as("cid"), swap.id, { version: 0, agree: true })))).toBe("404 ROSTER_SWAP_NOT_FOUND");
    expect((await run(() => swaps.listRosterSwaps(as("boss"), { scope: "decide" }))).items).toEqual([]);
    await run(() => swaps.answerRosterSwap(as("ben"), swap.id, { version: 0, agree: true }));
    expect(await kindOf("ana", DAYS[0])).toBe(shift.early);
    const [open] = (await run(() => swaps.listRosterSwaps(as("boss"), { scope: "decide" }))).items;
    expect(open.can.decide).toBe(true);
    const before = await versionNow();
    await run(() => swaps.decideRosterSwap(as("boss"), swap.id, { version: open.version, approve: true, note: "" }));
    expect([await kindOf("ana", DAYS[0]), await kindOf("ben", DAYS[0]), await kindOf("ana", DAYS[1]), await kindOf("ben", DAYS[1])]).toEqual([shift.late, shift.early, shift.early, "OFF"]);
    expect(await versionNow()).toBe(before + 1);
    await flush();
    expect([told("ana").at(-1), told("ben").at(-1)]).toEqual(["Your swap was approved", "Your swap was approved"]);
    const audits = await tenant.auditLog.findMany({ where: { entityId: swap.id } });
    expect(audits.map((a) => a.action).sort()).toEqual(["attendance.roster_swap_agreed", "attendance.roster_swap_approved", "attendance.roster_swap_asked"]);
    expect(JSON.stringify(audits)).not.toContain("Invented note");
  });

  it("race 3: publishing over a day of a swap that is being approved: never half of it", async () => {
    await ready();
    const swap = await ask("ana", "ben", DAYS[0]);
    await run(() => swaps.answerRosterSwap(as("ben"), swap.id, { version: 0, agree: true }));
    await save([works("ana", DAYS[0], shift.night)]);
    const version = await versionNow();
    const outcomes = await race(holdTeam, [() => swaps.decideRosterSwap(as("hr"), swap.id, { version: 1, approve: true, note: "" }), () => plan.publishRosterWeek(as("boss"), act(version))]);
    expect(winners(outcomes)).toBe(1);
    const now = [await kindOf("ana", DAYS[0]), await kindOf("ben", DAYS[0])];
    const { status } = await tenant.attendanceRosterSwap.findUniqueOrThrow({ where: { id: swap.id } });
    if (status === "APPROVED") expect(now).toEqual([shift.late, shift.early]);
    else expect([status, ...now]).toEqual(["EXPIRED", shift.night, shift.late]);
  });

  it("race 4: agree against withdraw, and two decisions: one winner, one notice", async () => {
    await ready();
    const swap = await ask("ana", "ben", DAYS[0]);
    const first = await race(holdTeam, [() => swaps.answerRosterSwap(as("ben"), swap.id, { version: 0, agree: true }), () => swaps.withdrawRosterSwap(as("ana"), swap.id, { version: 0 })]);
    expect(winners(first)).toBe(1);
    await tenant.attendanceRosterSwap.update({ where: { id: swap.id }, data: { status: "AGREED", version: 7 } });
    await flush();
    sent.list = [];
    const second = await race(holdTeam, [
      () => swaps.decideRosterSwap(as("hr"), swap.id, { version: 7, approve: true, note: "" }),
      () => swaps.decideRosterSwap(as("boss"), swap.id, { version: 7, approve: false, note: "Not this week" })
    ]);
    expect(winners(second)).toBe(1);
    expect(codes(second)).toEqual(["ROSTER_SWAP_DONE"]);
    await flush();
    expect(told("ana")).toHaveLength(1);
  });

  it("race 5: two swaps of one person on one day", async () => {
    await ready();
    const outcomes = await race(holdTeam, [
      () => swaps.askRosterSwap(as("ana"), { colleagueId: who.ben, date: DAYS[0], otherDate: null, note: "" }),
      () => swaps.askRosterSwap(as("cid"), { colleagueId: who.ana, date: DAYS[0], otherDate: null, note: "" })
    ]);
    expect([winners(outcomes), codes(outcomes)]).toEqual([1, ["ROSTER_SWAP_EXISTS"]]);
  });

  it("ends a swap when its days were published again, changed under it, or have come", async () => {
    await ready();
    const swap = await ask("ana", "ben", DAYS[0]);
    await publish([works("ben", DAYS[0], shift.night)]);
    expect((await tenant.attendanceRosterSwap.findUniqueOrThrow({ where: { id: swap.id } })).status).toBe("EXPIRED");
    const other = await ask("ana", "ben", DAYS[0]);
    await tenant.attendanceRosterDay.updateMany({ where: { userId: who.ben, date: dateOf(DAYS[0]) }, data: { startMinute: 1 } });
    expect(await refusal(run(() => swaps.answerRosterSwap(as("ben"), other.id, { version: 0, agree: true })))).toBe("409 ROSTER_SWAP_STALE");
    const third = await ask("ana", "ben", DAYS[0]);
    expect(await run(() => expireRosterSwaps())).toBe(0);
    expect(await run(() => expireRosterSwaps(new Date(`${DAYS[0]}T12:00:00.000Z`)))).toBe(1);
    expect((await tenant.attendanceRosterSwap.findUniqueOrThrow({ where: { id: third.id } })).status).toBe("EXPIRED");
  });

  it("while the roster is off, only refusing and withdrawing work", async () => {
    await ready();
    const swap = await ask("ana", "ben", DAYS[0]);
    await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { rosterEnabled: false } });
    expect(await refusal(run(() => swaps.answerRosterSwap(as("ben"), swap.id, { version: 0, agree: true })))).toBe("403 ROSTER_OFF");
    await run(() => swaps.answerRosterSwap(as("ben"), swap.id, { version: 0, agree: false }));
    await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { rosterEnabled: true, rosterSwapsEnabled: false } });
    expect(await refusal(ask("ana", "ben", DAYS[0]))).toBe("403 ROSTER_SWAPS_OFF");
  });

  it("loses its notes, and nothing else, when one of the two is erased", async () => {
    await ready();
    const { id } = await ask("ana", "ben", DAYS[0]);
    expect(await rosterEraseItems(tenant, who.cid)).toEqual([]);
    expect(await rosterEraseItems(tenant, who.ben)).toEqual([id]);
    await tenant.$transaction((tx) => eraseRosterTx(tx, [id]));
    expect(await tenant.attendanceRosterSwap.findUnique({ where: { id } })).toMatchObject({ note: null, status: "ASKED", askerId: who.ana });
    expect(await rowsOf("ana")).toHaveLength(2);
  });

  it("offers colleagues with something else on that day, and the days to give back", async () => {
    await ready();
    const options = await run(() => swaps.getSwapOptions(as("ana"), DAYS[0]));
    expect(options.colleagues.map((c) => c.id).sort()).toEqual([who.ben, who.cid].sort());
    expect(options.colleagues.find((c) => c.id === who.ben)?.backOn.map((b) => b.date)).toEqual([DAYS[1]]);
    expect(await refusal(run(() => swaps.getSwapOptions(as("ana"), DAYS[3])))).toBe("422 ROSTER_NOT_PUBLISHED");
  });
});

describe("a published day in the one shift rule", () => {
  /** A whole past month, so payroll counts it: its first Saturday worked, its first Monday off. */
  const month = rosterAddDays(today.slice(0, 7) + "-01", -1).slice(0, 7);
  const inMonth = Array.from({ length: 28 }, (_, n) => rosterAddDays(`${month}-01`, n));
  const weekday = (d: string) => new Date(`${d}T00:00:00.000Z`).getUTCDay();
  const saturday = inMonth.find((d) => weekday(d) === 6)!;
  const monday = inMonth.find((d) => weekday(d) === 1)!;
  const copy = { managerId: "", kind: "SHIFT", shiftName: "Early", startMinute: 360, endMinute: 900, breakMinutes: 60, graceMinutes: 5, shiftWeekdays: [1, 2, 3, 4, 5] };

  it("hours, overtime and the payroll month follow it, and nobody else's change", async () => {
    const payroll = async () => {
      const { report } = await run(() => computePayrollMonth(month));
      const of = (key: Who) => report.rows.find((r) => r.userId === who[key])!;
      return { ana: of("ana"), ben: of("ben") };
    };
    const hours = () => run(() => expectedHoursByDay([who.ana, who.ben], `${month}-01`, inMonth[27]));
    const [pay0, hours0] = [await payroll(), await hours()];
    expect(hours0.get(who.ana)?.get(saturday) ?? 0).toBe(0);
    await tenant.attendanceRosterDay.createMany({
      data: [
        { ...copy, managerId: who.boss, userId: who.ana, date: dateOf(saturday), shiftId: shift.early },
        { managerId: who.boss, userId: who.ana, date: dateOf(monday), kind: "OFF" }
      ]
    });
    const [pay1, hours1] = [await payroll(), await hours()];
    expect(hours1.get(who.ana)?.get(saturday)).toBe(8);
    expect(hours1.get(who.ana)?.get(monday) ?? 0).toBe(0);
    // One day more to work, one less: the month keeps its number of weekly offs.
    expect(pay1.ana.weeklyOffs).toBe(pay0.ana.weeklyOffs);
    expect({ ...pay1.ben }).toEqual({ ...pay0.ben });
    expect(hours1.get(who.ben)).toEqual(hours0.get(who.ben));
    // A holiday still wins over a rostered day.
    const calendar = await tenant.holidayCalendar.create({ data: { name: `Roster ${RUN}` }, select: { id: true } });
    await tenant.holiday.create({ data: { calendarId: calendar.id, date: dateOf(saturday), name: "Invented holiday" } });
    await tenant.user.update({ where: { id: who.ana }, data: { holidayCalendarId: calendar.id } });
    expect((await hours()).get(who.ana)?.get(saturday) ?? 0).toBe(0);
    await tenant.user.update({ where: { id: who.ana }, data: { holidayCalendarId: null } });
    await tenant.holidayCalendar.delete({ where: { id: calendar.id } });
  });

  it("the one-day and the many-days functions agree, and a night runs over midnight", async () => {
    await tenant.attendanceRosterDay.createMany({
      data: [
        { ...copy, managerId: who.boss, userId: who.ana, date: dateOf(saturday), shiftId: shift.night, startMinute: 1320, endMinute: 420 },
        { ...copy, managerId: who.boss, userId: who.ana, date: dateOf(rosterAddDays(saturday, 1)), shiftId: shift.late, startMinute: 840, endMinute: 1380 }
      ]
    });
    const people = [{ id: who.ana, managerId: who.boss }];
    const many = await run(() => shifts.shiftsForUsersInRange(people, `${month}-01`, inMonth[27]));
    for (const day of [saturday, rosterAddDays(saturday, 1), monday]) {
      expect(many.get(who.ana)?.(day) ?? null).toEqual((await run(() => shifts.shiftsForUsers(people, day))).get(who.ana) ?? null);
    }
    const sunday = rosterAddDays(saturday, 1);
    const at = (time: string) => run(() => shifts.currentWorkDay(who.ana, new Date(`${sunday}T${time}:00.000Z`), "UTC", "UTC"));
    expect((await at("02:00")).dateKey).toBe(saturday);
    expect(await at("13:30")).toMatchObject({ dateKey: sunday, shift: { startMinute: 840 } });
  });
});

describe("reading the board", () => {
  it("asks the same number of questions for 3 and for 40 people", async () => {
    const counting = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT, log: [{ emit: "event", level: "query" }] });
    let queries = 0;
    (counting as unknown as { $on: (e: string, fn: (q: { query: string }) => void) => void }).$on("query", ({ query }) => {
      if (/^\s*SELECT/i.test(query)) queries += 1;
    });
    // Leave on, a calendar, a published day and a shift of their own: every read the board can make.
    await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { leaveEnabled: true } });
    await publish([works("ana", DAYS[0], shift.early)]);
    await tenant.attendanceShiftAssignment.create({ data: { shiftId: shift.late, userId: who.ben, effectiveFrom: dateOf(rosterAddDays(WEEK, -30)) } });
    const seen = await run(() => board.getRosterBoard(as("hr"), { managerId: who.boss, week: WEEK }));
    const stored = await tenant.attendanceRosterWeek.findFirstOrThrow({ where: { managerId: who.boss } });
    expect(seen).toMatchObject({ team: { name: "Roster boss Test" }, published: { at: stored.publishedAt?.toISOString(), by: "Roster boss Test" } });
    expect(seen.people.find((p) => p.id === who.ben)?.days[0].usual.shift?.id).toBe(shift.late);
    const read = async () => {
      queries = 0;
      await runInTenant(counting as unknown as PrismaClient, () => board.getRosterBoard(as("boss"), { managerId: who.boss, week: WEEK }), ORG, "attendance-roster-integration");
      return queries;
    };
    await read();
    const few = await read();
    const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
    const emails = Array.from({ length: 40 }, (_, n) => `roster-many-${n}-${RUN}@integration.test`);
    await tenant.user.createMany({ data: emails.map((email, n) => ({ name: `Many ${n}`, email, passwordHash: "x", status: "ACTIVE" as const, roleId: role.id, managerId: who.boss })) });
    const many = await read();
    await tenant.user.deleteMany({ where: { email: { in: emails } } });
    await counting.$disconnect();
    expect(many).toBe(few);
    expect(many).toBeGreaterThan(3);
    expect(many).toBeLessThanOrEqual(10);
    await tenant.globalAttendanceSettings.update({ where: { id: "global" }, data: { leaveEnabled: false } });
  });
});
