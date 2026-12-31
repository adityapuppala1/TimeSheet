/**
 * Programme phase 6 against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database of tests/setup/global-setup.integration.ts.
 * Invented people only. What only a real database can prove: the migration re-runs cleanly; the plan's four races; who gets what from
 * every read, list, export and file; that a reminder is sent once; and that an erase leaves nothing behind.
 *
 * Each race holds the row the requests queue on, so they really overlap (hr-positions.integration.test.ts).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Prisma, PrismaClient } from "@prisma/client";
import { HR_PERF_DEFAULT_SETTINGS, type HrPerfCycleInput, type HrPerfReviewContent } from "@timesheet/shared";
import mariadb from "mariadb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter, mysqlConnectionConfig } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const module_ = vi.hoisted(() => ({ on: true, advanced: true }));
vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const status = () => ({ entitled: { core: true, performance: true }, enabled: { core: true, performance: module_.on }, documentStorageMb: 10_000 });
  return {
    ...(await importOriginal<object>()),
    isHrmsModuleOn: async () => module_.on,
    assertHrmsModuleEnabled: async () => {
      if (!module_.on) throw Object.assign(new Error("off"), { code: "HRMS_MODULE_OFF" });
      return status();
    },
    getHrmsStatus: async () => status(),
    getHrmsStatusCached: async () => status()
  };
});
vi.mock("../../src/services/plan-limits.service.js", async (importOriginal) => {
  const real = await importOriginal<{ getPlanningEntitlements: unknown }>();
  return { ...real, getPlanningEntitlements: async () => ({ hrmsPerformanceAdvancedEnabled: module_.advanced }) };
});
/** The dev box sends REAL email: nothing here may reach a mailer. */
const sent = vi.hoisted(() => ({ list: [] as Array<{ userId: string; title: string; body: string }>, failsFor: "" }));
vi.mock("../../src/services/notify.service.js", () => ({
  dispatchNotification: async (n: { userId: string; title: string; body: string }) => {
    if (n.userId === sent.failsFor) throw new Error("mail is down");
    sent.list.push(n);
  },
  dispatchTransactional: async () => ({ ok: true, status: "SENT" }),
  dispatchInAppToMany: async () => undefined
}));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail: async () => ({ ok: true, status: "SENT" }) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const settings = await import("../../src/services/hr-performance/settings.js");
const cycles = await import("../../src/services/hr-performance/cycles.service.js");
const goals = await import("../../src/services/hr-performance/goals.service.js");
const reviews = await import("../../src/services/hr-performance/reviews.service.js");
const peers = await import("../../src/services/hr-performance/peers.service.js");
const calibration = await import("../../src/services/hr-performance/calibration.service.js");
const plans = await import("../../src/services/hr-performance/plans.service.js");
const mine = await import("../../src/services/hr-performance/mine.service.js");
const { getPerfEntry } = await import("../../src/services/hr-performance/entry-view.js");
const { getPerfCycleEntries, getPerfTeam } = await import("../../src/services/hr-performance/lists.js");
const { remindPerfStep, runPerfReminders } = await import("../../src/services/hr-performance/reminders.js");
const { erasePerfTx, perfEraseItems } = await import("../../src/services/hr-performance/erase.js");
const { perfSubjectExport } = await import("../../src/services/hr-performance/subject-export.js");
const { hrAuditWhere } = await import("../../src/utils/hr-audit-visibility.js");

const MIGRATION = fileURLToPath(new URL("../../prisma/migrations/20261230100000_hrms_performance/migration.sql", import.meta.url));
const ORG = randomUUID();
const RUN = Date.now().toString(36);
const DEPARTMENT = `dep-perf-${RUN}`;
const DEPARTMENT_NAME = `Perf dept ${RUN}`;
/** Words no answer, notice or audit row may carry before the rules allow it. */
const SECRET = { rating: "Invented-secret-comment", promotion: "Invented-promotion-note", peer: "Invented-peer-words" };

let tenant: PrismaClient;
const who = { hr: "", viewer: "", boss: "", other: "", ana: "", ben: "", cid: "", dee: "" };
type Who = keyof typeof who;
const KEYS: Partial<Record<Who, string[]>> = { hr: ["hr:view", "hr:manage", "hr:config"], viewer: ["hr:view", "hr:manage"] };
const as = (key: Who) => ({ id: who[key], permissions: KEYS[key] ?? [], ip: "127.0.0.1" });
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-performance-integration");
const settled = <T>(p: Promise<T>) =>
  p.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error })
  );
const refusal = async (p: Promise<unknown>) => {
  const outcome = await settled(p);
  if (outcome.ok) throw new Error("It should have been refused.");
  const { code, statusCode } = outcome.error as { code?: string; statusCode?: number };
  return code ?? statusCode;
};

/** Runs `racing` while `lock` holds what they queue on, then lets them go. */
async function race<T>(lock: (tx: Prisma.TransactionClient) => Promise<unknown>, racing: (() => Promise<T>)[]) {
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
  await new Promise((resolve) => setTimeout(resolve, 500));
  release();
  await done;
  return Promise.all(outcomes);
}
type Outcome = { ok: true; value: unknown } | { ok: false; error: unknown };
const won = (outcomes: Outcome[]) => outcomes.filter((o) => o.ok).length;
/** Every loser got a 409 of ours: never a 500. */
function lost409(outcomes: Outcome[]) {
  for (const o of outcomes) if (!o.ok) expect(o.error).toMatchObject({ statusCode: 409, code: expect.stringMatching(/^HR_(PERF_\w+|REQUEST_BUSY)$/) });
}
const lockRow = (table: string, id: string) => (tx: Prisma.TransactionClient) => tx.$queryRawUnsafe(`SELECT * FROM \`${table}\` WHERE id = ? FOR UPDATE`, id);

const { hrChecklistToday } = await import("../../src/services/hr-checklists/run-views.js");
/** From the day the app works with (its own time zone), not the UTC day: they differ for hours around midnight. */
const dayFrom = (days: number) => new Date(Date.parse(hrChecklistToday()) + days * 86_400_000).toISOString().slice(0, 10);
type Shape = { self?: boolean; peer?: "anonymous" | "named"; calibration?: boolean; peerDueIn?: number; sharedWithPerson?: boolean };
function cycleInput({ self = true, peer, calibration: calibrated = false, peerDueIn = 5, sharedWithPerson = false }: Shape = {}): HrPerfCycleInput {
  const open = { startsOn: dayFrom(-20), dueOn: dayFrom(6) };
  return {
    name: `Cycle ${randomUUID().slice(0, 8)}`,
    periodStart: dayFrom(-100),
    periodEnd: dayFrom(60),
    audience: { departmentIds: [DEPARTMENT], employmentTypes: ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"], joinedBy: null, excludeIds: [] },
    reviewers: [],
    scaleId: "five",
    goalsWeight: 70,
    competenciesWeight: 30,
    phases: { GOALS: open, SELF: self ? open : null, PEER: peer ? { startsOn: dayFrom(-20), dueOn: dayFrom(peerDueIn) } : null, REVIEW: { startsOn: dayFrom(-10), dueOn: dayFrom(10) }, CALIBRATION: calibrated ? { startsOn: dayFrom(0), dueOn: dayFrom(15) } : null },
    peer: peer ? { anonymous: peer === "anonymous", minimum: 3, sharedWithPerson } : null,
    publishOn: dayFrom(20)
  };
}
const GOAL = { id: "goal-1", title: "Shorten the page load", description: "", category: "Delivery", weight: 100, measure: "From 420 ms to 250 ms", dueOn: dayFrom(30), link: null };

/** An open cycle with everybody of the invented department. */
async function openCycle(shape: Shape = {}, over: Partial<HrPerfCycleInput> = {}) {
  const input = { ...cycleInput(shape), ...over };
  const draft = await run(() => cycles.createPerfCycle(as("hr"), input));
  const { people } = await run(() => cycles.previewPerfCycle(as("hr"), input));
  return run(() => cycles.openPerfCycle(as("hr"), draft.id, { version: draft.version, people }));
}
const entryOf = async (cycleId: string, key: Who) => (await tenant.hrPerfEntry.findUniqueOrThrow({ where: { cycleId_userId: { cycleId, userId: who[key] } }, select: { id: true } })).id;
const versions = async (id: string) => {
  const [entry, sheet, rows] = await Promise.all([
    tenant.hrPerfEntry.findUniqueOrThrow({ where: { id }, select: { version: true, state: true } }),
    tenant.hrPerfSheet.findUniqueOrThrow({ where: { entryId: id }, select: { version: true, status: true } }),
    tenant.hrPerfReview.findMany({ where: { entryId: id }, select: { kind: true, version: true, status: true } })
  ]);
  const of = (kind: string) => rows.find((r) => r.kind === kind)!;
  return { entry, sheet, self: of("SELF"), review: of("MANAGER") };
};
async function sendGoals(id: string, key: Who) {
  const { version } = await run(() => goals.savePerfGoals(as(key), id, { version: 0, goals: [GOAL] }));
  await run(() => goals.submitPerfGoals(as(key), id, { version }));
}
async function approvedGoals(id: string, key: Who, reviewer: Who = "boss") {
  await sendGoals(id, key);
  const { sheet } = await versions(id);
  await run(() => goals.decidePerfGoals(as(reviewer), id, { version: sheet.version, decision: "APPROVE", note: "" }));
}
const ratings = (rating: number) => ({ goals: [{ goalId: GOAL.id, rating, comment: SECRET.rating }], competencies: HR_PERF_DEFAULT_SETTINGS.competencies.map((c) => ({ competencyId: c.id, rating })) });
async function submitSelf(id: string, key: Who) {
  const { self } = await versions(id);
  const { version } = await run(() => reviews.savePerfSelf(as(key), id, { version: self.version, content: { ...ratings(3), highlights: "", support: "" } }));
  await run(() => reviews.submitPerfSelf(as(key), id, { version }));
}
const reviewText = (rating: number): HrPerfReviewContent => ({ ...ratings(rating), strengths: "Clear", improvements: "Earlier", development: "", promotion: { suggested: true, note: SECRET.promotion } });
async function submitReview(id: string, rating = 4, reviewer: Who = "boss") {
  const { review } = await versions(id);
  const { version } = await run(() => reviews.savePerfReview(as(reviewer), id, { version: review.version, content: reviewText(rating) }));
  await run(() => reviews.submitPerfReview(as(reviewer), id, { version }));
}
async function reviewed(cycleId: string, key: Who, rating = 4, reviewer: Who = "boss") {
  const id = await entryOf(cycleId, key);
  await approvedGoals(id, key, reviewer);
  await submitSelf(id, key);
  await submitReview(id, rating, reviewer);
  return id;
}
async function publish(cycleId: string) {
  const { publish: counts } = await run(() => cycles.getPerfCycle(as("hr"), cycleId));
  return run(() => cycles.publishPerfCycle(as("hr"), cycleId, counts));
}

const texts = (value: unknown) => JSON.stringify(value);
const askAll = (id: string, keys: Who[]) => run(async () => peers.askPerfPeers(as("boss"), id, { version: (await versions(id)).entry.version, peerIds: keys.map((k) => who[k]) }));
async function answer(entryId: string, key: Who) {
  const { id } = await tenant.hrPerfPeerRequest.findUniqueOrThrow({ where: { entryId_authorId: { entryId, authorId: who[key] } }, select: { id: true } });
  const saved = await run(() => peers.savePerfPeer(as(key), id, { version: 0, content: { strengths: `${SECRET.peer} ${key}`, improvements: "More of it" } }));
  await run(() => peers.submitPerfPeer(as(key), id, { version: saved.version }));
  return id;
}

const readAt = async (id: string, key: Who) => (await run(() => getPerfEntry(as(key), id))).result!.publishedAt;
const auditsOf = (action: string, entityId?: string) => tenant.auditLog.count({ where: { action: `hr.performance_${action}`, actorId: { in: Object.values(who) }, ...(entityId ? { entityId } : {}) } });

const TABLES = ["hrPerfReminder", "hrPerfRatingChange", "hrPerfPeerRequest", "hrPerfReview", "hrPerfCheckIn", "hrPerfGoalChange", "hrPerfSheet", "hrPerfEntry", "hrPerfCycle", "hrPerfSettings", "hrImprovementPlanNote", "hrImprovementPlan"] as const;
async function clear() {
  for (const table of TABLES) await (tenant[table] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
}

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  await clear();
  const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
  for (const key of Object.keys(who) as Who[]) {
    who[key] = (await tenant.user.create({ data: { name: `Perf ${key} Test`, email: `hr-perf-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: role.id }, select: { id: true } })).id;
  }
  await tenant.hrDepartment.create({ data: { id: DEPARTMENT, name: DEPARTMENT_NAME, code: `P${RUN.slice(-7)}`.toUpperCase(), createdById: who.hr } });
  await tenant.user.updateMany({ where: { id: { in: [who.ana, who.ben, who.cid, who.dee] } }, data: { managerId: who.boss, department: DEPARTMENT_NAME } });
  // The organisation matches the text on the account to a department (people.ts).
  await tenant.hrOrgText.create({ data: { kind: "DEPARTMENT", textKey: DEPARTMENT_NAME.toLowerCase(), text: DEPARTMENT_NAME, targetId: DEPARTMENT, isName: true, createdById: who.hr } });
});
afterAll(async () => {
  if (!tenant) return;
  await clear();
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(who) } } });
  await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { managerId: null } });
  await tenant.hrOrgText.deleteMany({ where: { targetId: DEPARTMENT } });
  await tenant.hrDepartment.deleteMany({ where: { id: DEPARTMENT } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await tenant.$disconnect();
});
beforeEach(async () => {
  Object.assign(module_, { on: true, advanced: true });
  Object.assign(sent, { list: [], failsFor: "" });
  await clear();
});

describe("the migration", () => {
  it("runs again, whole, over its own output, without a change", async () => {
    const conn = await mariadb.createConnection({ ...mysqlConnectionConfig(process.env.DATABASE_URL ?? ""), multipleStatements: true });
    try {
      const shape = async () =>
        JSON.stringify(
          await conn.query(
            `SELECT LOWER(TABLE_NAME) AS t, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()
             AND (LOWER(TABLE_NAME) LIKE 'hrperf%' OR LOWER(TABLE_NAME) LIKE 'hrimprovementplan%') ORDER BY 1, ORDINAL_POSITION`
          )
        );
      const before = await shape();
      for (const part of ["hrperfentry", "finalRating", "hrimprovementplannote"]) expect(before).toContain(part);
      await conn.query(fs.readFileSync(MIGRATION, "utf8"));
      expect(await shape()).toBe(before);
    } finally {
      await conn.end();
    }
  });
});

describe("opening", () => {
  it("two at once open it once, with one sheet and two review rows for each person", async () => {
    const input = cycleInput();
    const draft = await run(() => cycles.createPerfCycle(as("hr"), input));
    const outcomes = await race(lockRow("HrPerfCycle", draft.id), [1, 2].map(() => () => cycles.openPerfCycle(as("hr"), draft.id, { version: draft.version, people: 4 })));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
    expect(await tenant.hrPerfEntry.count({ where: { cycleId: draft.id } })).toBe(4);
    expect(await tenant.hrPerfSheet.count()).toBe(4);
    expect(await tenant.hrPerfReview.count()).toBe(8);
  });

  it("tells everybody in it and their reviewer once, without a name, and not whoever opened it", async () => {
    const cycle = await openCycle();
    await vi.waitFor(() => expect(sent.list).toHaveLength(5));
    expect(sent.list.map((n) => n.userId).sort()).toEqual([who.ana, who.ben, who.cid, who.dee, who.boss].sort());
    expect(sent.list.every((n) => n.title === `${cycle.name} is open`)).toBe(true);
    expect(sent.list.find((n) => n.userId === who.boss)?.body).toContain("You review 4 people");
    expect(sent.list.find((n) => n.userId === who.ana)?.body).toContain("You are part of");
    expect(texts(sent.list.map((n) => [n.title, n.body]))).not.toMatch(/Perf \w+ Test/);
  });

  it("refuses another number of people than HR saw", async () => {
    const draft = await run(() => cycles.createPerfCycle(as("hr"), cycleInput()));
    expect(await refusal(run(() => cycles.openPerfCycle(as("hr"), draft.id, { version: draft.version, people: 3 })))).toBe("HR_PERF_CHANGED");
    expect(await tenant.hrPerfEntry.count()).toBe(0);
  });

  it("two first saves of the settings at once: the second is told", async () => {
    const save = (defaultGoalsWeight: number) => run(() => settings.saveHrPerfSettings(as("hr"), { ...HR_PERF_DEFAULT_SETTINGS, defaultGoalsWeight }));
    const outcomes = await Promise.all([10, 20].map((w) => settled(save(w))));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
  });

  it("names the people of a draft for whoever may edit it, and for nobody else", async () => {
    const input = cycleInput();
    const draft = await run(() => cycles.createPerfCycle(as("hr"), { ...input, audience: { ...input.audience, excludeIds: [who.dee] }, reviewers: [{ personId: who.ana, reviewerId: who.other }] }));
    expect(draft.names?.map((n) => n.name)).toEqual(["Perf ana Test", "Perf dee Test", "Perf other Test"]);
    expect((await run(() => cycles.getPerfCycle(as("viewer"), draft.id))).names).toBeNull();
  });
});

describe("race 1: saving", () => {
  it("two saves of one draft: one wins, the other is told", async () => {
    const cycle = await openCycle();
    const id = await entryOf(cycle.id, "ana");
    const outcomes = await race(lockRow("HrPerfEntry", id), [1, 2, 3].map((n) => () => goals.savePerfGoals(as("ana"), id, { version: 0, goals: [{ ...GOAL, title: `Try ${n}` }] })));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
    expect((await versions(id)).sheet.version).toBe(1);
  });

  it("a late save lands on nothing after a submit, a hand-over, a leave-out or a close", async () => {
    const cycle = await openCycle();
    const id = await entryOf(cycle.id, "ana");
    await approvedGoals(id, "ana");
    await submitSelf(id, "ana");
    const stale = (await versions(id)).review.version;
    const { version } = (await versions(id)).entry;
    await run(() => cycles.handOverPerfEntries(as("hr"), cycle.id, { items: [{ entryId: id, version, reviewerId: who.other }] }));
    // The former reviewer is nobody now, and the new one has to load the latest.
    expect(await refusal(run(() => reviews.savePerfReview(as("boss"), id, { version: stale, content: reviewText(1) })))).toBe("HR_PERF_ENTRY_NOT_FOUND");
    expect(await refusal(run(() => reviews.savePerfReview(as("other"), id, { version: stale, content: reviewText(1) })))).toBe("HR_PERF_CHANGED");
    const now = await versions(id);
    await run(() => reviews.leaveOutPerfEntry(as("hr"), id, { version: now.entry.version, reason: "Long leave" }));
    expect(await refusal(run(() => reviews.savePerfReview(as("other"), id, { version: now.review.version, content: reviewText(1) })))).toBe("HR_PERF_STATE");
  });
});

describe("race 2: submitting and deciding", () => {
  it("one decision on a goal sheet", async () => {
    const cycle = await openCycle();
    const id = await entryOf(cycle.id, "ana");
    await sendGoals(id, "ana");
    const { version } = (await versions(id)).sheet;
    const outcomes = await race<unknown>(lockRow("HrPerfEntry", id), [
      () => goals.decidePerfGoals(as("boss"), id, { version, decision: "APPROVE", note: "" }),
      () => goals.decidePerfGoals(as("boss"), id, { version, decision: "RETURN", note: "Change it" }),
      () => goals.withdrawPerfGoals(as("ana"), id, { version })
    ]);
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
  });

  it("a self review and the manager's review at once never leave an open self review under a finished one", async () => {
    const cycle = await openCycle({}, { phases: { ...cycleInput().phases, SELF: { startsOn: dayFrom(-20), dueOn: dayFrom(-2) } } });
    const id = await entryOf(cycle.id, "ana");
    await approvedGoals(id, "ana");
    const before = await versions(id);
    const self = await run(() => reviews.savePerfSelf(as("ana"), id, { version: before.self.version, content: { ...ratings(3), highlights: "", support: "" } }));
    const review = await run(() => reviews.savePerfReview(as("boss"), id, { version: before.review.version, content: reviewText(4) }));
    const outcomes = await race<unknown>(lockRow("HrPerfEntry", id), [() => reviews.submitPerfReview(as("boss"), id, { version: review.version }), () => reviews.submitPerfSelf(as("ana"), id, { version: self.version })]);
    lost409(outcomes);
    expect(won(outcomes)).toBeGreaterThan(0);
    const now = await versions(id);
    // Whoever came first: with the review in, the self review is closed.
    if (now.review.status === "SUBMITTED") expect(await refusal(run(() => reviews.savePerfSelf(as("ana"), id, { version: now.self.version, content: { ...ratings(3), highlights: "", support: "" } })))).toBe("HR_PERF_STATE");
  });

  it("submitting against a hand-over: the review is the old reviewer's, or refused, never lost", async () => {
    const cycle = await openCycle();
    const id = await entryOf(cycle.id, "ana");
    await approvedGoals(id, "ana");
    await submitSelf(id, "ana");
    const { review, entry } = await versions(id);
    const saved = await run(() => reviews.savePerfReview(as("boss"), id, { version: review.version, content: reviewText(4) }));
    const outcomes = await race<unknown>(lockRow("HrPerfEntry", id), [
      () => reviews.submitPerfReview(as("boss"), id, { version: saved.version }),
      () => cycles.handOverPerfEntries(as("hr"), cycle.id, { items: [{ entryId: id, version: entry.version, reviewerId: who.other }] })
    ]);
    expect(won(outcomes)).toBe(1);
    const row = await tenant.hrPerfEntry.findUniqueOrThrow({ where: { id }, select: { reviewerId: true } });
    const { status } = (await versions(id)).review;
    expect([row.reviewerId === who.boss, status]).toEqual(row.reviewerId === who.boss ? [true, "SUBMITTED"] : [false, "DRAFT"]);
  });
});

describe("race 3: calibration", () => {
  it("a changed rating and the end of calibration: the rating is in, or refused, and nothing changes after the lock", async () => {
    const cycle = await openCycle({ calibration: true });
    const id = await reviewed(cycle.id, "ana");
    const view = await run(() => calibration.getPerfCalibration(as("hr"), cycle.id));
    expect([view.rows.length, view.waiting]).toEqual([1, 3]);
    const outcomes = await race<unknown>(lockRow("HrPerfCycle", cycle.id), [
      () => calibration.finishPerfCalibration(as("hr"), cycle.id, { ready: 1, missing: 3 }),
      () => calibration.changePerfFinalRating(as("hr"), id, { from: 4, to: 2, reason: "Compared with others" })
    ]);
    lost409(outcomes);
    const { finalRating } = await tenant.hrPerfEntry.findUniqueOrThrow({ where: { id }, select: { finalRating: true } });
    expect(finalRating).toBe(outcomes[1].ok ? 2 : 4);
    const after = await run(() => calibration.getPerfCalibration(as("hr"), cycle.id));
    if (outcomes[0].ok) {
      expect(after.rows[0].locked).toBe(true);
      expect(await refusal(run(() => calibration.changePerfFinalRating(as("hr"), id, { from: finalRating!, to: 5, reason: "Again" })))).toBe("HR_PERF_STATE");
    }
  });

  it("two changes from the same rating: one", async () => {
    const cycle = await openCycle({ calibration: true });
    const id = await reviewed(cycle.id, "ana");
    const outcomes = await race<unknown>(lockRow("HrPerfEntry", id), [2, 3].map((to) => () => calibration.changePerfFinalRating(as("hr"), id, { from: 4, to, reason: "Compared" })));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
    expect(await tenant.hrPerfRatingChange.count({ where: { entryId: id } })).toBe(1);
  });
});

describe("race 4: publishing and closing", () => {
  it("publishes once, and tells each person once", async () => {
    const cycle = await openCycle();
    await reviewed(cycle.id, "ana");
    await vi.waitFor(() => expect(sent.list.length).toBeGreaterThan(0));
    sent.list = [];
    const counts = { ready: 1, missing: 3 };
    const outcomes = await race(lockRow("HrPerfCycle", cycle.id), [1, 2].map(() => () => cycles.publishPerfCycle(as("hr"), cycle.id, counts)));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
    await vi.waitFor(() => expect(sent.list.filter((n) => n.title.includes("your review is ready"))).toHaveLength(1));
  });

  it("a review submitted while the cycle closes is in, or refused", async () => {
    const cycle = await openCycle();
    const id = await entryOf(cycle.id, "ana");
    await approvedGoals(id, "ana");
    await submitSelf(id, "ana");
    const saved = await run(async () => reviews.savePerfReview(as("boss"), id, { version: (await versions(id)).review.version, content: reviewText(4) }));
    const outcomes = await race<unknown>(lockRow("HrPerfCycle", cycle.id), [() => cycles.closePerfCycle(as("hr"), cycle.id, { version: cycle.version, unfinished: 4 }), () => reviews.submitPerfReview(as("boss"), id, { version: saved.version })]);
    expect(outcomes[0].ok).toBe(true);
    lost409(outcomes);
    expect((await versions(id)).entry.state).toBe("NOT_FINISHED");
    expect(await refusal(run(() => reviews.submitPerfReview(as("boss"), id, { version: saved.version + 5 })))).toBe("HR_PERF_STATE");
  });

  it("acknowledging against taking back", async () => {
    const cycle = await openCycle();
    const id = await reviewed(cycle.id, "ana");
    await publish(cycle.id);
    const { version } = (await versions(id)).entry;
    const publishedAt = await readAt(id, "ana");
    const outcomes = await race<unknown>(lockRow("HrPerfEntry", id), [() => reviews.acknowledgePerfResult(as("ana"), id, { publishedAt, comment: "Read" }), () => reviews.withdrawPerfResult(as("hr"), id, { version, reason: "A mistake" })]);
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
  });
});

describe("acknowledging", () => {
  it("only the result the person has read: one corrected and published again since is refused", async () => {
    const cycle = await openCycle();
    const id = await reviewed(cycle.id, "ana");
    await publish(cycle.id);
    const first = await readAt(id, "ana");
    await run(async () => reviews.withdrawPerfResult(as("hr"), id, { version: (await versions(id)).entry.version, reason: "A mistake" }));
    await publish(cycle.id);
    const second = await readAt(id, "ana");
    expect(second).not.toBe(first);
    expect(await refusal(run(() => reviews.acknowledgePerfResult(as("ana"), id, { publishedAt: first })))).toBe("HR_PERF_CHANGED");
    expect((await versions(id)).entry.state).toBe("PUBLISHED");
    await run(() => reviews.acknowledgePerfResult(as("ana"), id, { publishedAt: second }));
    expect((await versions(id)).entry.state).toBe("ACKNOWLEDGED");
  });
});

describe("handing over many at once", () => {
  it("writes per new reviewer, not per person, and everybody has the right one", async () => {
    const role = await tenant.role.findUniqueOrThrow({ where: { name: "EMPLOYEE" }, select: { id: true } });
    const ids = Array.from({ length: 40 }, () => randomUUID());
    await tenant.user.createMany({ data: ids.map((id, i) => ({ id, name: `Perf crowd ${i}`, email: `hr-perf-crowd-${i}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE" as const, roleId: role.id, managerId: who.boss, department: DEPARTMENT_NAME })) });
    const statements: string[] = [];
    const counting = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT, log: [{ emit: "event", level: "query" }] });
    counting.$on("query", (e) => statements.push(e.query));
    try {
      const cycle = await openCycle();
      const entries = await tenant.hrPerfEntry.findMany({ where: { cycleId: cycle.id, userId: { in: ids } }, select: { id: true, version: true }, orderBy: { id: "desc" } });
      expect(entries).toHaveLength(40);
      const items = entries.map((e, i) => ({ entryId: e.id, version: e.version, reviewerId: i % 2 === 0 ? who.other : who.viewer }));
      await runInTenant(counting as unknown as PrismaClient, () => cycles.handOverPerfEntries(as("hr"), cycle.id, { items }), ORG, "hr-performance-integration");
      expect(statements.filter((s) => /^\s*UPDATE/i.test(s)).length).toBeLessThanOrEqual(4);
      expect(statements.filter((s) => /FOR UPDATE/i.test(s))).toHaveLength(1);
      const after = new Map((await tenant.hrPerfEntry.findMany({ where: { cycleId: cycle.id }, select: { id: true, reviewerId: true, version: true } })).map((e) => [e.id, e]));
      for (const item of items) expect(after.get(item.entryId)).toMatchObject({ reviewerId: item.reviewerId, version: item.version + 1 });
      expect(await tenant.auditLog.count({ where: { action: "hr.performance_handed_over", entityId: { in: items.map((i) => i.entryId) } } })).toBe(40);
    } finally {
      await counting.$disconnect();
      await tenant.hrPerfEntry.deleteMany({ where: { userId: { in: ids } } });
      await tenant.user.deleteMany({ where: { id: { in: ids } } });
    }
  });
});

describe("goals left out", () => {
  it("closes the sheet or the goal change that waits for a decision", async () => {
    const cycle = await openCycle();
    const [ana, ben] = [await entryOf(cycle.id, "ana"), await entryOf(cycle.id, "ben")];
    await sendGoals(ana, "ana");
    await approvedGoals(ben, "ben");
    await run(async () => goals.proposePerfGoalChange(as("ben"), ben, { version: (await versions(ben)).sheet.version, goals: [{ ...GOAL, title: "Another title" }], reason: "It moved" }));
    for (const id of [ana, ben]) await run(async () => reviews.leaveOutPerfGoals(as("hr"), id, { version: (await versions(id)).entry.version, reason: "Joined late" }));
    expect([(await versions(ana)).sheet.status, (await versions(ben)).sheet.status]).toEqual(["RETURNED", "APPROVED"]);
    expect(await tenant.hrPerfGoalChange.findMany({ where: { entryId: ben }, select: { status: true } })).toEqual([{ status: "WITHDRAWN" }]);
    for (const id of [ana, ben]) expect((await run(() => getPerfEntry(as("boss"), id))).can.decideGoals).toBe(false);
  });
});

describe("a draft cycle with the caller's own reviewer", () => {
  it("somebody else's choice does not block their later saves; a choice of their own is still refused", async () => {
    await tenant.user.update({ where: { id: who.hr }, data: { managerId: who.boss }, select: { id: true } });
    try {
      const input = { ...cycleInput(), reviewers: [{ personId: who.hr, reviewerId: who.other }] };
      const colleague = { ...as("viewer"), permissions: KEYS.hr! };
      const draft = await run(() => cycles.createPerfCycle(colleague, input));
      const saved = await run(() => cycles.savePerfCycle(as("hr"), draft.id, { version: draft.version, cycle: { ...input, name: "Another name" } }));
      expect(saved.name).toBe("Another name");
      expect(await refusal(run(() => cycles.savePerfCycle(as("hr"), draft.id, { version: saved.version, cycle: { ...input, reviewers: [{ personId: who.hr, reviewerId: who.ben }] } })))).toBe("HR_PERF_OWN");
    } finally {
      await tenant.user.update({ where: { id: who.hr }, data: { managerId: null }, select: { id: true } });
    }
  });
});

describe("the people list", () => {
  it("says what the caller can do with each line, and nothing on their own", async () => {
    await tenant.user.update({ where: { id: who.hr }, data: { managerId: who.boss, department: DEPARTMENT_NAME }, select: { id: true } });
    try {
      const cycle = await openCycle();
      await reviewed(cycle.id, "ana");
      await publish(cycle.id);
      const canOf = async (key: Who) => Object.fromEntries((await run(() => getPerfCycleEntries(as(key), cycle.id, {}))).items.map((r) => [r.person.id, r.can]));
      const hr = await canOf("hr");
      expect([hr[who.ana], hr[who.ben], hr[who.hr]]).toEqual([{ handOver: false }, { handOver: true }, { handOver: false }]);
      expect((await canOf("viewer"))[who.ben]).toEqual({ handOver: false });
      const team = (await run(() => getPerfTeam(as("boss"), {}))).items;
      expect(new Set(team.map((r) => JSON.stringify(r.can)))).toEqual(new Set([JSON.stringify({ handOver: false })]));
    } finally {
      await tenant.user.update({ where: { id: who.hr }, data: { managerId: null }, select: { id: true } });
    }
  });
});

describe("nobody sees more than the plan's table says", () => {
  it("an unpublished review is in no answer the person, a colleague or hr:view alone can get", async () => {
    const cycle = await openCycle({ calibration: true });
    const id = await reviewed(cycle.id, "ana");
    const own = await run(() => getPerfEntry(as("ana"), id));
    expect([own.as, own.review, own.result, own.ratingChanges, own.hrNotes]).toEqual(["SELF", null, null, [], null]);
    const hrView = await run(() => getPerfEntry(as("viewer"), id));
    expect([hrView.self, hrView.review, hrView.result, hrView.peers, hrView.workFacts]).toEqual([null, null, null, null, null]);
    expect(await refusal(run(() => getPerfEntry(as("ben"), id)))).toBe("HR_PERF_ENTRY_NOT_FOUND");
    expect(await refusal(run(() => getPerfEntry(as("ben"), randomUUID())))).toBe("HR_PERF_ENTRY_NOT_FOUND");

    const answers = await run(async () => [
      hrView,
      await mine.getPerfMine(as("ana")),
      await perfSubjectExport(as("viewer"), who.ana),
      await getPerfCycleEntries(as("viewer"), cycle.id, {}),
      await getPerfTeam(as("boss"), {}),
      await cycles.getPerfCycle(as("viewer"), cycle.id),
      (await calibration.exportPerfCycle(as("viewer"), cycle.id, "progress")).bytes.toString("utf8")
    ]);
    for (const answer of answers) for (const secret of [SECRET.rating, SECRET.promotion, "\"finalRating\":4"]) expect(texts(answer)).not.toContain(secret);
    // Their own words are theirs; the manager's are not in their file yet.
    const file = await run(() => perfSubjectExport(as("ana"), who.ana));
    expect(file.perfReviews.rows[0]).toMatchObject({ review: null, finalRating: null, publishedOn: null });
    expect(texts(file)).not.toContain(SECRET.promotion);

    expect(await refusal(run(() => calibration.getPerfCalibration(as("viewer"), cycle.id)))).toBe(403);
    expect(await refusal(run(() => calibration.exportPerfCycle(as("viewer"), cycle.id, "ratings")))).toBe(403);
    expect(await refusal(run(() => calibration.getPerfSpread(as("viewer"), cycle.id)))).toBe(403);
    for (const key of ["ana", "boss"] as const) {
      expect(await refusal(run(() => cycles.getPerfCycle(as(key), cycle.id)))).toBe(403);
      expect(await refusal(run(() => getPerfCycleEntries(as(key), cycle.id, {})))).toBe(403);
    }
  });

  it("after publishing the person has the review and the rating, but never the promotion; taken back, it is gone again", async () => {
    const cycle = await openCycle();
    const id = await reviewed(cycle.id, "ana");
    await publish(cycle.id);
    const own = await run(() => getPerfEntry(as("ana"), id));
    expect(own.review).toMatchObject({ content: { promotion: null }, returnedNote: "" });
    expect(own.result).toMatchObject({ finalRating: 4, finalLabel: "Above", adjusted: false });
    expect(texts(own)).not.toContain(SECRET.promotion);
    const file = await run(() => perfSubjectExport(as("ana"), who.ana));
    expect(file.perfReviews.rows[0]).toMatchObject({ finalRating: "Above" });
    // hr:view alone reads published reviews only when the workspace says so.
    expect((await run(() => getPerfEntry(as("viewer"), id))).result).toBeNull();
    await run(async () => reviews.withdrawPerfResult(as("hr"), id, { version: (await versions(id)).entry.version, reason: "Invented-hr-reason" }));
    const again = await run(() => getPerfEntry(as("ana"), id));
    expect([again.review, again.result]).toEqual([null, null]);
    expect(texts(again)).not.toContain("Invented-hr-reason");
  });

  it("no number the person gets moves while their result is calibrated", async () => {
    const cycle = await openCycle({ calibration: true });
    const id = await reviewed(cycle.id, "ana");
    const before = await run(() => getPerfEntry(as("ana"), id));
    await run(() => calibration.changePerfFinalRating(as("hr"), id, { from: 4, to: 2, reason: "Compared" }));
    expect(await run(() => getPerfEntry(as("ana"), id))).toEqual(before);
    expect(before.version).toBe(0);
  });

  it("HR opening a submitted self review is logged, before there is a manager review", async () => {
    const cycle = await openCycle();
    const id = await entryOf(cycle.id, "ana");
    await approvedGoals(id, "ana");
    await run(() => getPerfEntry(as("hr"), id));
    expect(await auditsOf("review_viewed", id)).toBe(0);
    await submitSelf(id, "ana");
    await run(() => getPerfEntry(as("hr"), id));
    expect(await auditsOf("review_viewed", id)).toBe(1);
  });

  it("HR on their own entry is the person, and somebody else must act on it", async () => {
    await tenant.user.update({ where: { id: who.hr }, data: { managerId: who.boss, department: DEPARTMENT_NAME }, select: { id: true } });
    try {
      const cycle = await openCycle({ calibration: true });
      const id = await reviewed(cycle.id, "hr");
      const own = await run(() => getPerfEntry(as("hr"), id));
      expect([own.as, own.review, own.result, own.can.reopen]).toEqual(["SELF", null, null, []]);
      const view = await run(() => calibration.getPerfCalibration(as("hr"), cycle.id));
      expect([view.rows, view.callerIsIn]).toEqual([[], true]);
      expect(await refusal(run(() => calibration.changePerfFinalRating(as("hr"), id, { from: 4, to: 5, reason: "Mine" })))).toBe("HR_PERF_OWN");
      expect(await refusal(run(() => reviews.leaveOutPerfEntry(as("hr"), id, { version: own.version, reason: "Mine" })))).toBe("HR_PERF_OWN");
      expect(texts((await run(() => calibration.exportPerfCycle(as("hr"), cycle.id, "ratings"))).bytes.toString("utf8"))).not.toContain("Perf hr Test");
      // Their own rows are not on their Audit log page either; another HR reader has them.
      const rows = (caller: string) => tenant.auditLog.count({ where: { AND: [{ entity: "HrPerfEntry", entityId: id }, hrAuditWhere(["hr:view", "hr:approve", "hr:documents:sensitive"], caller, { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] })] } });
      expect(await rows(who.hr)).toBe(0);
      expect(await rows(who.viewer)).toBeGreaterThan(3);
      expect(await tenant.auditLog.count({ where: { AND: [{ entity: "HrPerfCycle", entityId: cycle.id }, hrAuditWhere(["hr:view"], who.hr, { exitIds: [], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] })] } })).toBeGreaterThan(0);
    } finally {
      await tenant.user.update({ where: { id: who.hr }, data: { managerId: null }, select: { id: true } });
    }
  });

  it("audit rows and notices hold no text, no name and no rating", async () => {
    const cycle = await openCycle({ calibration: true });
    const id = await reviewed(cycle.id, "ana");
    await run(() => calibration.changePerfFinalRating(as("hr"), id, { from: 4, to: 2, reason: "Invented-reason" }));
    await run(() => getPerfEntry(as("hr"), id));
    await vi.waitFor(() => expect(sent.list.length).toBeGreaterThan(2));
    const rows = await tenant.auditLog.findMany({ where: { action: { startsWith: "hr.performance_" }, actorId: { in: Object.values(who) } }, select: { action: true, metadata: true } });
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["hr.performance_rating_changed", "hr.performance_review_viewed", "hr.performance_cycle_opened"]));
    for (const secret of [...Object.values(SECRET), "Invented-reason", GOAL.title, "Perf ana Test", "\"to\":2"]) {
      expect(texts(rows)).not.toContain(secret);
      expect(texts(sent.list.map((n) => [n.title, n.body]))).not.toContain(secret);
    }
  });
});

describe("peer feedback", () => {

  it("anonymous: nothing before the due date, nothing with too few, and never who wrote it", async () => {
    const cycle = await openCycle({ peer: "anonymous", sharedWithPerson: true });
    const id = await entryOf(cycle.id, "ana");
    await askAll(id, ["ben", "cid", "dee"]);
    await answer(id, "ben");
    await answer(id, "cid");
    const early = await run(() => getPerfEntry(as("boss"), id));
    expect(early.peers).toMatchObject({ shown: "HIDDEN_UNTIL_DUE", received: null, answers: [] });
    expect(early.peers?.asked?.map((a) => a.answered)).toEqual([null, null, null]);
    // Past the due date, with two answers of the three that are needed.
    const past = async () => {
      const row = await tenant.hrPerfCycle.findUniqueOrThrow({ where: { id: cycle.id }, select: { config: true } });
      const config = row.config as unknown as HrPerfCycleInput;
      await tenant.hrPerfCycle.update({ where: { id: cycle.id }, data: { config: { ...config, phases: { ...config.phases, PEER: { startsOn: dayFrom(-20), dueOn: dayFrom(-1) } } } }, select: { id: true } });
    };
    await tenant.hrPerfPeerRequest.updateMany({ where: { entryId: id, authorId: who.dee }, data: { strengths: SECRET.peer } });
    await past();
    expect((await run(() => getPerfEntry(as("hr"), id))).peers).toMatchObject({ shown: "TOO_FEW", received: null, answers: [] });
    await tenant.hrPerfPeerRequest.updateMany({ where: { entryId: id, authorId: who.dee }, data: { status: "SUBMITTED" } });
    const shown = await run(() => getPerfEntry(as("hr"), id));
    expect(shown.peers).toMatchObject({ shown: "YES", received: 3 });
    expect(shown.peers?.answers.map((a) => a.by)).toEqual([null, null, null]);
    // The person: not before the result, and never who was asked.
    expect((await run(() => getPerfEntry(as("ana"), id))).peers).toBeNull();
    // HR's file about an author does not say that they wrote it; the author's own does.
    expect((await run(() => perfSubjectExport(as("hr"), who.ben))).perfFeedbackWritten.rows).toEqual([]);
    expect((await run(() => perfSubjectExport(as("ben"), who.ben))).perfFeedbackWritten.rows).toHaveLength(1);
    // Somebody who answered and becomes an HR admin later: they know their own text, so they do not get the others.
    const later = await run(() => getPerfEntry({ ...as("ben"), permissions: KEYS.hr! }, id));
    expect([later.as, later.peers]).toEqual(["HR", null]);
    expect(texts(later)).not.toContain(SECRET.peer);
  });

  it("anonymous: answering and declining leave no audit row; with names they do", async () => {
    for (const peer of ["anonymous", "named"] as const) {
      const cycle = await openCycle({ peer });
      const id = await entryOf(cycle.id, "ana");
      await askAll(id, ["ben", "cid", "dee"]);
      await answer(id, "ben");
      const { id: request } = await tenant.hrPerfPeerRequest.findUniqueOrThrow({ where: { entryId_authorId: { entryId: id, authorId: who.cid } }, select: { id: true } });
      await run(() => peers.declinePerfPeer(as("cid"), request, { version: 0 }));
      const rows = peer === "named" ? 1 : 0;
      expect([await auditsOf("peer_answered", cycle.id), await auditsOf("peer_declined", cycle.id)], peer).toEqual([rows, rows]);
    }
  });

  it("anonymous: a reminder goes to everybody who was asked, whatever they did", async () => {
    const cycle = await openCycle({ peer: "anonymous", peerDueIn: 0 });
    const id = await entryOf(cycle.id, "ana");
    await askAll(id, ["ben", "cid", "dee"]);
    await answer(id, "ben");
    await vi.waitFor(() => expect(sent.list.filter((n) => n.title.includes("asked for feedback"))).toHaveLength(3));
    sent.list = [];
    await run(runPerfReminders);
    expect(sent.list.filter((n) => n.title.includes("peer feedback due")).map((n) => n.userId).sort()).toEqual([who.ben, who.cid, who.dee].sort());
  });

  it("anonymous: an HR admin is not asked; with names they are", async () => {
    const before = await tenant.user.findUniqueOrThrow({ where: { id: who.other }, select: { roleId: true } });
    const admin = await tenant.role.findFirstOrThrow({ where: { permissions: { some: { permission: { key: "hr:config" } } } }, select: { id: true } });
    await tenant.user.update({ where: { id: who.other }, data: { roleId: admin.id }, select: { id: true } });
    try {
      const ask = async (peer: "anonymous" | "named") => {
        const id = await entryOf((await openCycle({ peer })).id, "ana");
        return askAll(id, ["ben", "cid", "other"]);
      };
      expect(await refusal(ask("anonymous"))).toBe("HR_PERF_PERSON_INVALID");
      expect(await tenant.hrPerfPeerRequest.count()).toBe(0);
      await ask("named");
    } finally {
      await tenant.user.update({ where: { id: who.other }, data: { roleId: before.roleId }, select: { id: true } });
    }
  });

  it("somebody who was asked cannot become the reviewer, by a hand-over or by bringing the person back", async () => {
    const cycle = await openCycle({ peer: "anonymous" });
    const id = await entryOf(cycle.id, "ana");
    await askAll(id, ["ben", "cid", "dee"]);
    const { version } = (await versions(id)).entry;
    expect(await refusal(run(() => cycles.handOverPerfEntries(as("hr"), cycle.id, { items: [{ entryId: id, version, reviewerId: who.ben }] })))).toBe("HR_PERF_PERSON_INVALID");
    await run(() => reviews.leaveOutPerfEntry(as("hr"), id, { version, reason: "Long leave" }));
    const back = (reviewer: Who) => run(() => cycles.addPerfPeople(as("hr"), cycle.id, { people: [{ personId: who.ana, reviewerId: who[reviewer] }] }));
    expect(await refusal(back("ben"))).toBe("HR_PERF_PERSON_INVALID");
    expect((await versions(id)).entry.state).toBe("LEFT_OUT");
    await back("other");
    expect((await versions(id)).entry.state).toBe("ACTIVE");
  });

  it("a request belongs to the person asked; the person it is about, their reviewer and HR get a 404", async () => {
    const cycle = await openCycle({ peer: "named" });
    const id = await entryOf(cycle.id, "ana");
    await askAll(id, ["ben"]);
    const request = await answer(id, "ben");
    for (const key of ["ana", "boss", "hr", "cid"] as const) expect(await refusal(run(() => peers.getPerfPeerRequest(as(key), request)))).toBe("HR_PERF_REQUEST_NOT_FOUND");
    expect((await run(() => getPerfEntry(as("boss"), id))).peers?.answers[0].by?.name).toBe("Perf ben Test");
  });

  it("two rounds of asking at once ask nobody twice", async () => {
    const cycle = await openCycle({ peer: "named" });
    const id = await entryOf(cycle.id, "ana");
    const { version } = (await versions(id)).entry;
    const outcomes = await race<unknown>(lockRow("HrPerfEntry", id), [["ben", "cid"], ["ben", "dee"]].map((keys) => () => peers.askPerfPeers(as("boss"), id, { version, peerIds: keys.map((k) => who[k as Who]) })));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
    expect(await tenant.hrPerfPeerRequest.count({ where: { entryId: id } })).toBe(2);
  });
});

describe("improvement plans", () => {
  const PLAN = { reason: "Invented-plan-reason", targets: [{ id: "t1", text: "Answer within a day", dueOn: dayFrom(20) }], support: "Weekly talk", reviewDates: [dayFrom(10), dayFrom(20)], startsOn: dayFrom(0), endsOn: dayFrom(30) };

  it("a reviewer cannot name somebody else to run it, and always reads what they created", async () => {
    await openCycle({}, { reviewers: [{ personId: who.ana, reviewerId: who.other }] });
    const create = (managerId: string | null) => run(() => plans.createPerfPlan(as("other"), { personId: who.ana, managerId, plan: PLAN }));
    const outcome = await settled(create(who.boss));
    expect(outcome).toMatchObject({ ok: false, error: { statusCode: 422, details: { problems: [{ path: "managerId" }] } } });
    expect(await tenant.hrImprovementPlan.count()).toBe(0);
    for (const managerId of [null, who.other]) expect((await create(managerId)).manager?.id).toBe(who.other);
  });

  it("the person cannot tell that a draft exists; from the start they read it, and nobody else does", async () => {
    const draft = await run(() => plans.createPerfPlan(as("hr"), { personId: who.ana, managerId: null, plan: PLAN }));
    expect(await refusal(run(() => plans.getPerfPlan(as("ana"), draft.id)))).toBe("HR_PERF_PLAN_NOT_FOUND");
    expect((await run(() => mine.getPerfMine(as("ana")))).plans).toEqual([]);
    expect((await run(() => perfSubjectExport(as("ana"), who.ana))).improvementPlans.rows).toEqual([]);
    expect((await run(() => perfSubjectExport(as("viewer"), who.ana))).improvementPlans).toMatchObject({ rows: [], note: expect.any(String) });
    const outcomes = await race(lockRow("HrImprovementPlan", draft.id), [1, 2].map(() => () => plans.startPerfPlan(as("hr"), draft.id, { version: draft.version })));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
    const own = await run(() => plans.getPerfPlan(as("ana"), draft.id));
    expect(own.can).toEqual({ edit: false, start: false, remove: false, extend: false, note: false, close: false, markRead: true });
    for (const key of ["viewer", "ben", "other"] as const) expect(await refusal(run(() => plans.getPerfPlan(as(key), draft.id)))).toBe("HR_PERF_PLAN_NOT_FOUND");
    // ADMIN reads the email log: the words do not say what it is.
    await vi.waitFor(() => expect(sent.list.length).toBeGreaterThan(0));
    for (const n of sent.list) expect(`${n.title} ${n.body}`).not.toMatch(/improvement|plan/i);
  });
});

describe("the module and the plan", () => {
  it("switched off: reads stay, a new cycle and new people do not", async () => {
    const cycle = await openCycle();
    const id = await entryOf(cycle.id, "ana");
    module_.on = false;
    await run(() => getPerfEntry(as("ana"), id));
    await run(() => cycles.getPerfCycle(as("hr"), cycle.id));
    expect(await refusal(run(() => cycles.createPerfCycle(as("hr"), cycleInput())))).toBe("HRMS_MODULE_OFF");
  });

  it("peer feedback and calibration need the plan when the cycle is opened", async () => {
    module_.advanced = false;
    const draft = await run(() => cycles.createPerfCycle(as("hr"), cycleInput({ calibration: true })));
    expect(await refusal(run(() => cycles.openPerfCycle(as("hr"), draft.id, { version: draft.version, people: 4 })))).toBe("HR_PERF_NOT_IN_PLAN");
  });
});

describe("reminders", () => {
  it("two replicas send one, and HR's own goes once a day", async () => {
    const cycle = await openCycle({}, { phases: { ...cycleInput().phases, GOALS: { startsOn: dayFrom(-20), dueOn: dayFrom(0) } } });
    await Promise.all([run(runPerfReminders), run(runPerfReminders)]);
    const goalsDue = sent.list.filter((n) => n.title.includes("goals due"));
    expect(goalsDue.map((n) => n.userId).sort()).toEqual([who.ana, who.ben, who.cid, who.dee].sort());
    const outcomes = await Promise.all([1, 2].map(() => settled(run(() => remindPerfStep(as("viewer"), cycle.id, { step: "SELF" })))));
    expect(won(outcomes)).toBe(1);
    lost409(outcomes);
  });
});

describe("reminding by hand", () => {
  const remindable = async (key: Who, cycleId: string) => (await run(() => cycles.getPerfCycle(as(key), cycleId))).progress.filter((p) => p.canRemind).map((p) => p.step);

  it("the button is offered exactly for a step that has started and has somebody left, once a day, to hr:manage", async () => {
    const cycle = await openCycle({ peer: "named" });
    const all = await remindable("viewer", cycle.id);
    // Nobody was asked for feedback yet, so there is nobody to remind.
    expect(all).toContain("SELF");
    expect(all).not.toContain("PEER");
    expect(await run(() => cycles.getPerfCycle({ ...as("viewer"), permissions: ["hr:view"] }, cycle.id)).then((v) => v.progress.some((p) => p.canRemind))).toBe(false);
    await run(() => remindPerfStep(as("viewer"), cycle.id, { step: "SELF" }));
    expect(await remindable("viewer", cycle.id)).toEqual(all.filter((s) => s !== "SELF"));
    expect(await refusal(run(() => remindPerfStep(as("viewer"), cycle.id, { step: "SELF" })))).toBe("HR_PERF_REMINDED");
    // Moved to tomorrow: the button goes, and the write refuses.
    const stored = await tenant.hrPerfCycle.findUniqueOrThrow({ where: { id: cycle.id } });
    const config = stored.config as { phases: Record<string, unknown> };
    await tenant.hrPerfCycle.update({ where: { id: cycle.id }, data: { config: { ...config, phases: { ...config.phases, REVIEW: { startsOn: dayFrom(1), dueOn: dayFrom(9) } } } as never }, select: { id: true } });
    expect(await remindable("viewer", cycle.id)).not.toContain("REVIEW");
    expect(await refusal(run(() => remindPerfStep(as("viewer"), cycle.id, { step: "REVIEW" })))).toBe("HR_PERF_NOT_STARTED");
  });

  it("peer feedback: a named round that is all answered has nobody left; an anonymous one never says so", async () => {
    for (const peer of ["named", "anonymous"] as const) {
      const cycle = await openCycle({ peer });
      const id = await entryOf(cycle.id, "ana");
      await askAll(id, ["ben", "cid", "dee"]);
      expect(await remindable("viewer", cycle.id), peer).toContain("PEER");
      for (const key of ["ben", "cid", "dee"] as const) await answer(id, key);
      expect((await remindable("viewer", cycle.id)).includes("PEER"), peer).toBe(peer === "anonymous");
      const counted = (await run(() => cycles.getPerfCycle(as("viewer"), cycle.id))).progress.find((p) => p.step === "PEER");
      expect(counted, peer).toMatchObject({ done: peer === "named" ? 3 : null, total: 3 });
    }
  });

  it("counts the people who were told, not the ones it tried", async () => {
    const cycle = await openCycle();
    sent.failsFor = who.ben;
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await run(() => remindPerfStep(as("viewer"), cycle.id, { step: "SELF" }))).toEqual({ told: 3 });
  });
});

describe("erasing", () => {
  it("race: whatever waits behind an erase is refused, and nothing is written on the erased records", async () => {
    const cycle = await openCycle({ peer: "named", calibration: true });
    const [ana, ben] = [await entryOf(cycle.id, "ana"), await reviewed(cycle.id, "ben")];
    await approvedGoals(ana, "ana");
    await run(async () => peers.askPerfPeers(as("boss"), ana, { version: (await versions(ana)).entry.version, peerIds: [who.cid, who.dee] }));
    const plan = await run(() => plans.createPerfPlan(as("hr"), { personId: who.ana, managerId: who.boss, plan: { reason: "Invented", targets: [{ id: "t1", text: "Answer", dueOn: dayFrom(20) }], support: "Talks", reviewDates: [dayFrom(10)], startsOn: dayFrom(0), endsOn: dayFrom(30) } }));
    const { version: running } = await run(() => plans.startPerfPlan(as("hr"), plan.id, { version: plan.version }));
    const requestOf = async (key: Who) => (await tenant.hrPerfPeerRequest.findUniqueOrThrow({ where: { entryId_authorId: { entryId: ana, authorId: who[key] } }, select: { id: true, version: true } }))!;
    const [cid, dee] = [await requestOf("cid"), await requestOf("dee")];
    const words = { strengths: SECRET.peer, improvements: SECRET.peer };
    const ready = await run(() => peers.savePerfPeer(as("dee"), dee.id, { version: dee.version, content: words }));
    const now = await versions(ana);
    const theirs = await versions(ben);
    // A sheet that can still be written, for the draft save of goals.
    const third = await entryOf(cycle.id, "dee");
    const items = (await Promise.all([who.ana, who.ben, who.dee].map((id) => run(() => perfEraseItems(tenant, id))))).flat();
    const outcomes = await race<unknown>((tx) => erasePerfTx(tx, items, new Date()), [
      () => reviews.savePerfSelf(as("ana"), ana, { version: now.self.version, content: { ...ratings(3), highlights: "", support: "" } }),
      () => reviews.submitPerfSelf(as("ana"), ana, { version: now.self.version }),
      () => goals.savePerfGoals(as("dee"), third, { version: 0, goals: [GOAL] }),
      () => goals.addPerfCheckIn(as("ana"), ana, { goalId: GOAL.id, progress: 50, status: "ON_TRACK", comment: SECRET.rating }),
      () => goals.proposePerfGoalChange(as("ana"), ana, { version: now.sheet.version, goals: [{ ...GOAL, title: "Another" }], reason: "Moved" }),
      () => reviews.leaveOutPerfEntry(as("hr"), ana, { version: now.entry.version, reason: "Late" }),
      () => calibration.changePerfFinalRating(as("hr"), ben, { from: 4, to: 2, reason: "Compared" }),
      () => cycles.handOverPerfEntries(as("hr"), cycle.id, { items: [{ entryId: ben, version: theirs.entry.version, reviewerId: who.other }] }),
      () => peers.savePerfPeer(as("cid"), cid.id, { version: cid.version, content: words }),
      () => peers.submitPerfPeer(as("dee"), dee.id, { version: ready.version }),
      () => plans.notePerfPlan(as("boss"), plan.id, { version: running, reviewDate: dayFrom(10), progress: "ON_TRACK", note: "Talked" }),
      () => plans.closePerfPlan(as("hr"), plan.id, { version: running, outcome: "MET", note: "Done" })
    ]);
    expect(outcomes.map((o) => (o.ok ? "written" : (o.error as { code?: string }).code))).toEqual(outcomes.map(() => "HR_PERSON_ERASED"));
    const left = await Promise.all([
      tenant.hrPerfReview.count({ where: { entryId: { in: [ana, ben] }, NOT: { content: { equals: Prisma.DbNull } } } }),
      tenant.hrPerfSheet.count({ where: { entryId: third, NOT: { goals: { equals: Prisma.DbNull } } } }),
      tenant.hrPerfCheckIn.count({ where: { entryId: ana } }),
      tenant.hrPerfGoalChange.count({ where: { entryId: ana } }),
      tenant.hrPerfRatingChange.count({ where: { entryId: ben } }),
      tenant.hrPerfPeerRequest.count({ where: { entryId: ana, strengths: { not: null } } }),
      tenant.hrImprovementPlanNote.count({ where: { planId: plan.id } }),
      tenant.hrImprovementPlan.count({ where: { id: plan.id, outcome: { not: null } } })
    ]);
    expect(left).toEqual(left.map(() => 0));
    // Later, with the versions of now: refused the same way, and the page offers nothing.
    const after = await versions(ana);
    expect(await refusal(run(() => reviews.savePerfReview(as("boss"), ana, { version: after.review.version, content: reviewText(1) })))).toBe("HR_PERSON_ERASED");
    const view = await run(() => getPerfEntry(as("hr"), ana));
    expect([view.can.leaveOut, view.can.leaveGoalsOut, view.can.askPeers, view.can.reopen]).toEqual([false, false, false, []]);
  });

  it("an erased record neither holds up the end of calibration nor is changed by it", async () => {
    const cycle = await openCycle({ calibration: true });
    const ana = await reviewed(cycle.id, "ana");
    const ben = await reviewed(cycle.id, "ben");
    const items = await run(() => perfEraseItems(tenant, who.ana));
    await tenant.$transaction((tx) => erasePerfTx(tx, items, new Date()));
    const before = (await versions(ana)).entry.version;
    const view = await run(() => calibration.getPerfCalibration(as("hr"), cycle.id));
    expect(view.rows).toHaveLength(1);
    await run(() => calibration.finishPerfCalibration(as("hr"), cycle.id, { ready: 1, missing: view.waiting }));
    const locks = await tenant.hrPerfEntry.findMany({ where: { id: { in: [ana, ben] } }, select: { id: true, lockedAt: true } });
    expect(locks.filter((l) => l.lockedAt !== null).map((l) => l.id)).toEqual([ben]);
    await tenant.hrPerfEntry.update({ where: { id: ana }, data: { lockedAt: new Date() } });
    await run(() => calibration.reopenPerfCalibration(as("hr"), cycle.id, { reason: "Again" }));
    expect((await versions(ana)).entry.version).toBe(before);
  });

  it("clears everything about the person, keeps what they wrote about a colleague, and the pages still open", async () => {
    const cycle = await openCycle({ peer: "named", calibration: true });
    const id = await reviewed(cycle.id, "ana");
    const ben = await entryOf(cycle.id, "ben");
    await run(async () => peers.askPerfPeers(as("boss"), ben, { version: (await versions(ben)).entry.version, peerIds: [who.ana] }));
    await tenant.hrPerfPeerRequest.updateMany({ where: { entryId: ben }, data: { status: "SUBMITTED", strengths: SECRET.peer } });
    await run(() => calibration.changePerfFinalRating(as("hr"), id, { from: 4, to: 2, reason: "Compared" }));
    const items = await run(() => perfEraseItems(tenant, who.ana));
    expect(items).toEqual([`entry:${id}`]);
    await tenant.$transaction((tx) => erasePerfTx(tx, items, new Date()));
    expect(await run(() => perfEraseItems(tenant, who.ana))).toEqual([]);
    const left = await Promise.all([
      tenant.hrPerfEntry.findUnique({ where: { id }, select: { finalRating: true, hrNotes: true, acknowledgementComment: true } }),
      tenant.hrPerfSheet.findUnique({ where: { entryId: id }, select: { goals: true, sentGoals: true, note: true } }),
      tenant.hrPerfReview.findMany({ where: { entryId: id }, select: { content: true, score: true, workFacts: true, returnedNote: true } }),
      tenant.hrPerfRatingChange.findMany({ where: { entryId: id }, select: { fromRating: true, toRating: true, reason: true } })
    ]);
    for (const row of left.flat()) for (const value of Object.values(row ?? {})) expect(value).toBeNull();
    expect((await tenant.hrPerfPeerRequest.findFirstOrThrow({ where: { entryId: ben }, select: { strengths: true } })).strengths).toBe(SECRET.peer);
    await run(() => getPerfEntry(as("hr"), id));
    await run(() => calibration.getPerfCalibration(as("hr"), cycle.id));
    await run(() => calibration.getPerfSpread(as("hr"), cycle.id));
  });
});
