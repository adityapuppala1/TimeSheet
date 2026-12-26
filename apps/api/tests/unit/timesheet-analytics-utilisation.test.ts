/**
 * Reports → Analytics utilisation, against the shared definitions (services/workspace-metrics.ts).
 *
 * It was wrong four ways at once, and every one of them was quiet:
 *   1. Capacity counted every working day in the range, including the ones still to come. The
 *      panel defaults to the whole month, so on the 2nd a person who had logged both days in full
 *      read about 9%.
 *   2. Only people with rows appeared — so the 0% row, the one a manager most needs, never did.
 *   3. Draft and rejected hours counted as utilisation.
 *   4. Leave was not subtracted (the workload board does subtract it), and capacity was multiplied
 *      by the person's TARGET utilisation while being labelled contracted capacity.
 *
 * The stand-in database evaluates the `where` clauses and the `groupBy` it is given, so these tests
 * check which rows come back, not merely that a query was written.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Person = {
  id: string;
  name: string;
  status: "ACTIVE" | "INACTIVE" | "PENDING_VERIFICATION";
  deletedAt: Date | null;
  isAgent: boolean;
  weeklyCapacityHours: number | null;
  plannedUtilizationPct: number | null;
  projects: string[];
  createdAt: Date;
};

const LONG_AGO = new Date("2025-01-06T04:30:00.000Z");

const ASHA: Person = { id: "asha", name: "Asha", status: "ACTIVE", deletedAt: null, isAgent: false, weeklyCapacityHours: 40, plannedUtilizationPct: 80, projects: ["p1"], createdAt: LONG_AGO };
const BEN: Person = { id: "ben", name: "Ben", status: "ACTIVE", deletedAt: null, isAgent: false, weeklyCapacityHours: null, plannedUtilizationPct: null, projects: ["p2"], createdAt: LONG_AGO };
const BOT: Person = { id: "bot", name: "Triage bot", status: "ACTIVE", deletedAt: null, isAgent: true, weeklyCapacityHours: null, plannedUtilizationPct: null, projects: ["p1"], createdAt: LONG_AGO };
const DANA: Person = { id: "dana", name: "Dana", status: "INACTIVE", deletedAt: null, isAgent: false, weeklyCapacityHours: 40, plannedUtilizationPct: null, projects: ["p1"], createdAt: LONG_AGO };

const state = vi.hoisted(() => ({
  people: [] as any[],
  rows: [] as Array<Record<string, any>>,
  bookings: [] as Array<Record<string, any>>,
  findManyCalls: [] as Array<Record<string, any>>
}));

function inRange(value: Date, cond: any): boolean {
  if (cond === undefined) return true;
  if (cond instanceof Date) return value.getTime() === cond.getTime();
  if (cond.gte && value < cond.gte) return false;
  if (cond.lte && value > cond.lte) return false;
  if (cond.lt && value >= cond.lt) return false;
  if (cond.gt && value <= cond.gt) return false;
  return true;
}

function rowMatches(row: Record<string, any>, where: Record<string, any>): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    if (key === "deletedAt") {
      if (cond === null ? row.deletedAt !== null : true) return false;
    } else if (key === "workDate") {
      if (!inRange(row.workDate, cond)) return false;
    } else if (key === "reviewedAt") {
      if (cond?.not === null ? row.reviewedAt == null : !inRange(row.reviewedAt, cond)) return false;
    } else if (key === "status") {
      if (typeof cond === "string" ? row.status !== cond : !cond.in.includes(row.status)) return false;
    } else if (["userId", "projectId", "moduleId", "ticketId", "activityType", "billable"].includes(key)) {
      if (typeof cond === "object" && cond?.in) {
        if (!cond.in.includes(row[key])) return false;
      } else if (row[key] !== cond) return false;
    } else {
      throw new Error(`the fake timesheet table does not understand \`${key}\``);
    }
  }
  return true;
}

function personMatches(p: any, where: Record<string, any>): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    if (key === "id") {
      if (typeof cond === "string" ? p.id !== cond : !cond.in.includes(p.id)) return false;
    } else if (key === "deletedAt") {
      if (cond === null && p.deletedAt !== null) return false;
    } else if (key === "status") {
      if (typeof cond === "string" ? p.status !== cond : p.status === cond.not) return false;
    } else if (key === "isAgent") {
      if (p.isAgent !== cond) return false;
    } else if (key === "accountType") {
      if ((p.accountType ?? "EMPLOYEE") !== cond) return false;
    } else if (key === "projectAssignments") {
      if (!p.projects.includes(cond.some.projectId)) return false;
    } else {
      throw new Error(`the fake directory does not understand \`${key}\``);
    }
  }
  return true;
}

// V17 Phase B: approved leave / holidays are covered by leave-capacity tests; none here.
vi.mock("../../src/services/leave-capacity.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/leave-capacity.service.js")>()),
  absenceByPerson: async () => new Map()
}));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    timesheet: {
      groupBy: vi.fn(async (args: any) => {
        const groups = new Map<string, any>();
        for (const row of state.rows.filter((r) => rowMatches(r, args.where))) {
          const key = args.by.map((k: string) => String(row[k])).join("|");
          const g = groups.get(key) ?? {
            ...Object.fromEntries(args.by.map((k: string) => [k, row[k]])),
            _sum: { totalHours: 0, billedAmount: null as number | null },
            _count: { _all: 0, billedAmount: 0 }
          };
          g._sum.totalHours += row.totalHours;
          if (row.billedAmount != null) {
            g._sum.billedAmount = (g._sum.billedAmount ?? 0) + row.billedAmount;
            g._count.billedAmount += 1;
          }
          g._count._all += 1;
          groups.set(key, g);
        }
        return [...groups.values()];
      }),
      findMany: vi.fn(async (args: any) => {
        state.findManyCalls.push(args);
        return state.rows.filter((r) => rowMatches(r, args.where));
      })
    },
    user: {
      findMany: vi.fn(async (args: any) => state.people.filter((p) => personMatches(p, args?.where))),
      count: vi.fn(async (args: any) => args.where.id.in.filter((id: string) => args.where.accountType === "EXTERNAL" && id.startsWith("ext-")).length)
    },
    resourceBooking: {
      findMany: vi.fn(async (args: any) =>
        state.bookings.filter(
          (b) => args.where.userId.in.includes(b.userId) && b.isTimeOff === args.where.isTimeOff && b.startDate <= args.where.startDate.lte && b.endDate >= args.where.endDate.gte
        )
      )
    }
  }
}));

vi.mock("../../src/services/planning.service.js", () => ({
  getPlanningSettings: vi.fn(async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 }))
}));

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function row(userId: string, iso: string, hours: number, over: Record<string, any> = {}) {
  return {
    id: `${userId}-${iso}-${hours}-${over.status ?? "APPROVED"}`,
    userId,
    projectId: "p1",
    moduleId: "m1",
    ticketId: null,
    activityType: "DEVELOPMENT",
    workDate: day(iso),
    totalHours: hours,
    status: "APPROVED",
    billable: true,
    billedAmount: null,
    billedCurrency: null,
    submittedAt: new Date(`${iso}T09:00:00.000Z`),
    reviewedAt: new Date(`${iso}T12:00:00.000Z`),
    reviewedById: "ben",
    approvalDeadline: null,
    slaBreachAt: null,
    deletedAt: null,
    ...over
  };
}

const { buildTimesheetAnalytics } = await import("../../src/services/timesheet-analytics.service.js");
const { buildTimesheetReport } = await import("../../src/services/timesheet-report.service.js");

beforeAll(() => {
  // Friday 2 October 2026, 10:00 IST.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-02T04:30:00.000Z"));
});
afterAll(() => vi.useRealTimers());

beforeEach(() => {
  state.people = [ASHA, BEN, BOT, DANA];
  state.rows = [row("asha", "2026-10-01", 8), row("asha", "2026-10-02", 8)];
  state.bookings = [];
  state.findManyCalls = [];
});

const october = { from: "2026-10-01", to: "2026-10-31" };
const rowFor = (result: any, id: string) => result.utilisation.find((r: any) => r.userId === id);

describe("capacity", () => {
  it("counts working days up to today, not the rest of the range", async () => {
    const result = await buildTimesheetAnalytics(october);
    // Thu 1st + Fri 2nd. Counting all 22 working days of October read 16h as 9%.
    expect(result.range.workingDaysToDate).toBe(2);
    expect(rowFor(result, "asha")).toMatchObject({ loggedHours: 16, capacityHours: 16, utilisationPct: 100 });
  });

  it("reports target utilisation beside capacity, never multiplied into it", async () => {
    const result = await buildTimesheetAnalytics(october);
    // Asha's target is 80%. Her capacity is still her contracted 16h, not 12.8h.
    expect(rowFor(result, "asha")).toMatchObject({ capacityHours: 16, targetUtilisationPct: 80 });
    expect(rowFor(result, "ben").targetUtilisationPct).toBe(100);
  });

  it("subtracts time off, as the workload board does", async () => {
    state.bookings = [{ userId: "ben", isTimeOff: true, startDate: day("2026-10-02"), endDate: day("2026-10-02"), hoursPerDay: 8 }];
    const result = await buildTimesheetAnalytics(october);
    expect(rowFor(result, "ben")).toMatchObject({ capacityHours: 8, timeOffHours: 8 });
  });

  it("has no capacity — and so no utilisation — for a range entirely in the future", async () => {
    const result = await buildTimesheetAnalytics({ from: "2026-11-01", to: "2026-11-30" });
    expect(rowFor(result, "ben")).toMatchObject({ capacityHours: null, utilisationPct: null });
  });
});

describe("who is in the table", () => {
  it("includes an active person who logged nothing, at 0%", async () => {
    const result = await buildTimesheetAnalytics(october);
    expect(rowFor(result, "ben")).toMatchObject({ loggedHours: 0, capacityHours: 16, utilisationPct: 0 });
  });

  it("never lists an AI agent identity or a deactivated person", async () => {
    state.rows.push(row("bot", "2026-10-01", 3), row("dana", "2026-10-01", 5));
    const result = await buildTimesheetAnalytics(october);
    expect(result.utilisation.map((r: any) => r.userId).sort()).toEqual(["asha", "ben"]);
    // Their hours are still hours somebody worked: they stay in the totals.
    expect(result.totals.hours).toBe(24);
  });

  it("tells people who are not employees apart from inactive ones, and keeps their hours in the totals", async () => {
    state.rows.push(row("ext-rex", "2026-10-01", 4), row("dana", "2026-10-01", 5));
    const result = await buildTimesheetAnalytics(october);
    expect([result.hiddenNotEmployees, result.hiddenInactivePeople, result.totals.hours]).toEqual([1, 1, 25]);
  });

  it("limits the idle people to the project being reported on", async () => {
    const result = await buildTimesheetAnalytics({ ...october, projectId: "p1" });
    expect(result.utilisation.map((r: any) => r.userId)).toEqual(["asha"]);
  });

  it("lists only the people who logged in scope when filtered to a ticket, module or activity", async () => {
    // A ticket, a module or an activity has no members. Falling back to "everybody" listed every
    // person in the workspace at full capacity and a near-0% figure for one ticket's hours.
    state.rows = [row("asha", "2026-10-01", 3, { ticketId: "tk1", moduleId: "m2", activityType: "TESTING" })];
    for (const filter of [{ ticketId: "tk1" }, { moduleId: "m2" }, { activityType: "TESTING" }]) {
      const result = await buildTimesheetAnalytics({ ...october, ...filter });
      expect(result.utilisation.map((r: any) => r.userId), JSON.stringify(filter)).toEqual(["asha"]);
    }
  });

  it("never lists an invitee who has not verified yet as an idle row", async () => {
    state.people = [ASHA, BEN, { ...BEN, id: "eve", name: "Eve", status: "PENDING_VERIFICATION" }];
    const result = await buildTimesheetAnalytics(october);
    expect(result.utilisation.map((r: any) => r.userId).sort()).toEqual(["asha", "ben"]);
  });

  it("counts a mid-range joiner's capacity from the day they joined", async () => {
    // Joined 08:30 IST on Friday the 2nd: one working day of capacity, not two.
    state.people = [ASHA, { ...BEN, id: "faye", name: "Faye", createdAt: new Date("2026-10-02T03:00:00.000Z") }];
    const result = await buildTimesheetAnalytics(october);
    expect(rowFor(result, "faye")).toMatchObject({ capacityHours: 8, utilisationPct: 0 });
    expect(rowFor(result, "asha").capacityHours).toBe(16);
  });
});

describe("which hours count", () => {
  it("is submitted + approved; drafts and rejected hours are reported as excluded", async () => {
    state.rows.push(
      row("asha", "2026-10-02", 3, { status: "SUBMITTED" }),
      row("asha", "2026-10-02", 4, { status: "DRAFT" }),
      row("asha", "2026-10-02", 2, { status: "REJECTED" })
    );
    const result = await buildTimesheetAnalytics(october);
    expect(rowFor(result, "asha").loggedHours).toBe(19);
    expect(result.totals.hours).toBe(19);
    expect(result.totals.excluded).toEqual({ draftHours: 4, rejectedHours: 2, draftEntries: 1, rejectedEntries: 1 });
  });

  it("plus what it excludes, adds up to the grouped report beside it, which lists every status", async () => {
    // The Reports page shows both: the grouped report (status filter defaults to any status) and
    // this panel (logged hours only). They are different definitions on purpose; what must hold is
    // that the difference is exactly the hours and entries the panel says it left out.
    state.rows.push(
      row("asha", "2026-10-02", 3, { status: "SUBMITTED" }),
      row("ben", "2026-10-02", 4, { status: "DRAFT" }),
      row("asha", "2026-10-02", 2, { status: "REJECTED" })
    );
    const analytics = await buildTimesheetAnalytics(october);
    const grouped = await buildTimesheetReport(october, "status");
    const { draftHours, rejectedHours, draftEntries, rejectedEntries } = analytics.totals.excluded;
    expect(analytics.totals.hours + draftHours + rejectedHours).toBeCloseTo(grouped.totals.hours, 2);
    expect(analytics.totals.entries + draftEntries + rejectedEntries).toBe(grouped.totals.entries);
  });
});

describe("how it reads the table", () => {
  it("aggregates in the database instead of loading every row, and orders the one sample it does load", async () => {
    await buildTimesheetAnalytics(october);
    // The only row-level read is the approval-latency sample: reviewed rows, newest first, columns
    // the latency needs and nothing else. It used to be `take: 20001` of fully-joined rows with no
    // order, so which rows survived the cap was up to the database.
    expect(state.findManyCalls).toHaveLength(1);
    const sample = state.findManyCalls[0];
    expect(sample.orderBy).toEqual({ reviewedAt: "desc" });
    expect(sample.include).toBeUndefined();
    expect(sample.where.reviewedAt).toEqual({ not: null });
  });

  it("counts an approval-SLA breach from the deadline alone, never the sweep's stamp", async () => {
    // The rule (workspace-metrics.ts): reviewed after the deadline. A stamp left on a row reviewed
    // in time is not a breach, and a late review is one whether or not the sweep ran.
    state.rows = [
      row("asha", "2026-10-01", 8, { approvalDeadline: new Date("2026-10-01T13:00:00.000Z"), slaBreachAt: new Date("2026-10-01T11:00:00.000Z") }),
      row("asha", "2026-10-02", 8, { approvalDeadline: new Date("2026-10-02T11:00:00.000Z"), slaBreachAt: null })
    ];
    const result = await buildTimesheetAnalytics(october);
    expect(result.approvalLatency.breached).toBe(1);
    expect(result.approvalLatency.breachRatePct).toBe(50);
    expect(state.findManyCalls[0].select.slaBreachAt).toBeUndefined();
  });

  it("prices each activity in its own currency and never adds two currencies together", async () => {
    state.rows = [
      row("asha", "2026-10-01", 8, { billedAmount: 8000, billedCurrency: "INR" }),
      row("asha", "2026-10-02", 2, { billedAmount: 100, billedCurrency: "USD" }),
      row("asha", "2026-10-02", 1, { billedAmount: null, billedCurrency: null })
    ];
    const result = await buildTimesheetAnalytics(october);
    const dev = result.activityMix.find((m: any) => m.activity === "DEVELOPMENT")!;
    expect(dev.hours).toBe(11);
    expect(dev.costByCurrency).toEqual([
      { currency: "INR", amount: 8000 },
      { currency: "USD", amount: 100 }
    ]);
    expect(dev.unratedEntries).toBe(1);
  });
});
