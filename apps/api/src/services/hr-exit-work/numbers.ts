/** Exit numbers of twelve whole months (programme phase 8 D15), and the same figures as a file. */
import type { Prisma } from "@prisma/client";
import { HR_EXIT_INTERVIEW_REASON_LABELS, hrExitNumbersQuerySchema, type HrExitNumbers, type HrHiddenCounts } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { CSV_EOL, UTF8_BOM, csvCell } from "../../utils/csv.js";
import { audit } from "../audit.service.js";
import { readExitInterviews } from "../hr-offboarding/exit-views.js";
import { hrExitAiOn } from "../hr-organisation/ai-features.js";
import { hrOrgPersonOf, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { dayOf, HR_EXIT_WORK_STATUSES, momentDate } from "./access.js";
import { groupsOfHalves, headcountOn, leaverNumbers, type HrLeaver, type HrNumbersPerson } from "./numbers-rules.js";
import { exitPeriodOf, headcountDays, type HrExitPeriod } from "./period.js";
import type { HrExitActor } from "./settings.js";
import { EMPLOYEE_WHERE } from "../people-visibility.service.js";

const dayStart = (d: Date | null) => (d === null ? null : new Date(`${dayOf(d)}T00:00:00.000Z`));

const USER = { id: true, status: true, deletedAt: true, joinDate: true, createdAt: true, lastWorkingDate: true, department: true } as const satisfies Prisma.UserSelect;
const EXIT = { id: true, userId: true, type: true, lastWorkingDate: true, interviewAt: true, erasedAt: true } as const satisfies Prisma.HrExitSelect;
/** Every employee, those who left included, and the completed exits with a last day, the earliest first. A caller that has read them passes them on. */
export interface ExitPeople {
  users: ReadonlyArray<Prisma.UserGetPayload<{ select: typeof USER }>>;
  exits: ReadonlyArray<Prisma.HrExitGetPayload<{ select: typeof EXIT }>>;
}
const loadExitPeople = async (): Promise<ExitPeople> => ({
  users: await prisma.user.findMany({ where: EMPLOYEE_WHERE, select: USER }),
  exits: await prisma.hrExit.findMany({ where: { status: "COMPLETED", lastWorkingDate: { not: null } }, orderBy: { lastWorkingDate: "asc" }, select: EXIT })
});

async function periodFacts(period: HrExitPeriod, read?: ExitPeople) {
  const { users, exits } = read ?? (await loadExitPeople());
  const known = new Map(users.map((u) => [u.id, u]));
  const joinedOf = (u: { joinDate: Date | null; createdAt: Date }) => u.joinDate ?? momentDate(u.createdAt);
  const lastExit = new Map(exits.map((e) => [e.userId, e]));
  const people = users.map((u): HrNumbersPerson => {
    if (u.status === "ACTIVE" && u.deletedAt === null) return { id: u.id, joined: joinedOf(u), left: null };
    return { id: u.id, joined: joinedOf(u), left: lastExit.get(u.id)?.lastWorkingDate ?? u.lastWorkingDate ?? (u.deletedAt && momentDate(u.deletedAt)) ?? "UNKNOWN" };
  });
  const inside = (d: Date | null): d is Date => d !== null && d >= period.start && d <= period.end;
  const own = exits.filter((e) => inside(e.lastWorkingDate) && known.has(e.userId));
  const leaverOf = (userId: string, lastDay: Date, resigned: boolean): HrLeaver => {
    const u = known.get(userId)!;
    return { resigned, joined: dayStart(u.joinDate), lastDay, department: u.department?.trim() ?? "" };
  };
  // Accounts that ended without an exit, by the last day that was noted.
  const plain = users.filter((u) => (u.status !== "ACTIVE" || u.deletedAt !== null) && !lastExit.has(u.id) && inside(dayStart(u.lastWorkingDate)));
  const leavers = [...own.map((e) => leaverOf(e.userId, e.lastWorkingDate!, e.type === "RESIGNATION")), ...plain.map((u) => leaverOf(u.id, dayStart(u.lastWorkingDate)!, false))];
  const second = new Date(Date.UTC(period.start.getUTCFullYear(), period.start.getUTCMonth() + 6, 1));
  const interviewed = own.filter((e) => e.interviewAt !== null && e.erasedAt === null);
  return { people, leavers, second, interviewed: [interviewed.filter((e) => e.lastWorkingDate! < second), interviewed.filter((e) => e.lastWorkingDate! >= second)].map((half) => half.map((e) => e.id)) };
}

/** `halves`: the exits of each half year of the window. */
async function mainReasons(halves: ReadonlyArray<readonly string[]>): Promise<HrHiddenCounts> {
  const interviews = await readExitInterviews(prisma, halves.flat());
  return groupsOfHalves(
    halves.map((ids) =>
      ids.flatMap((id) => {
        const interview = interviews.get(id);
        return interview ? [HR_EXIT_INTERVIEW_REASON_LABELS[interview.mainReason]] : [];
      })
    )
  );
}

async function settlementsOf(period: HrExitPeriod): Promise<HrExitNumbers["settlement"]> {
  const rows = await prisma.hrExit.findMany({ where: { status: { in: [...HR_EXIT_WORK_STATUSES] }, lastWorkingDate: { gte: period.start, lte: period.end }, fnfDueOn: { not: null }, fnfPaidOn: { not: null } }, select: { fnfDueOn: true, fnfPaidOn: true } });
  return { measured: rows.length, onTime: rows.filter((r) => r.fnfPaidOn! <= r.fnfDueOn!).length };
}

const settlementWheres = (viewer: { id: string }) => {
  const today = hrToday();
  const unpaid = { userId: { not: viewer.id }, erasedAt: null, status: { in: [...HR_EXIT_WORK_STATUSES] }, fnfPaidOn: null } satisfies Prisma.HrExitWhereInput;
  return { soon: { ...unpaid, fnfDueOn: { gte: today, lte: hrDaysAfter(today, 7) } }, over: { ...unpaid, fnfDueOn: { lt: today } } } satisfies Record<string, Prisma.HrExitWhereInput>;
};

/** The first of each, by name and day. `late`: the exits whose clearance is late, the earliest last day first. */
async function nearestOf({ soon, over }: ReturnType<typeof settlementWheres>, late: Prisma.HrExitWhereInput): Promise<HrExitNumbers["nearest"]> {
  const select = { id: true, userId: true, fnfDueOn: true, lastWorkingDate: true } as const;
  const [due, overdue, clearance] = await Promise.all([
    prisma.hrExit.findFirst({ where: soon, orderBy: [{ fnfDueOn: "asc" }, { id: "asc" }], select }),
    prisma.hrExit.findFirst({ where: over, orderBy: [{ fnfDueOn: "asc" }, { id: "asc" }], select }),
    prisma.hrExit.findFirst({ where: late, orderBy: [{ lastWorkingDate: "asc" }, { id: "asc" }], select })
  ]);
  const people = await loadHrOrgPeople(prisma, [due, overdue, clearance].map((e) => e?.userId ?? null));
  const said = (exit: typeof due, day: Date | null | undefined) => (exit && day ? { exitId: exit.id, person: hrOrgPersonOf(people, exit.userId)!, day: dayOf(day) } : null);
  return { settlementDue: said(due, due?.fnfDueOn), settlementOverdue: said(overdue, overdue?.fnfDueOn), clearanceLate: said(clearance, clearance?.lastWorkingDate) };
}

/** As it is now, without the reader's own exit. */
async function rightNow(viewer: HrExitActor): Promise<Pick<HrExitNumbers, "now" | "nextSettlements" | "nearest">> {
  const today = hrToday();
  const others = { userId: { not: viewer.id }, erasedAt: null } satisfies Prisma.HrExitWhereInput;
  const working = { ...others, status: { in: [...HR_EXIT_WORK_STATUSES] } } satisfies Prisma.HrExitWhereInput;
  const wheres = settlementWheres(viewer);
  const { soon, over } = wheres;
  const open = await prisma.hrExit.count({ where: { ...others, status: { in: ["SUBMITTED", "ACCEPTED"] } } });
  const month = { gte: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)), lt: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1)) };
  const lastDayThisMonth = await prisma.hrExit.count({ where: { ...others, status: "ACCEPTED", lastWorkingDate: month } });
  const ended = await prisma.hrExit.findMany({ where: { ...working, lastWorkingDate: { lt: today } }, select: { id: true } });
  const late = await prisma.hrExitClearance.groupBy({ by: ["exitId"], where: { state: "OPEN", exitId: { in: ended.map((e) => e.id) } } });
  const next = await prisma.hrExit.findMany({ where: { OR: [soon, over] }, orderBy: [{ fnfDueOn: "asc" }, { id: "asc" }], take: 5, select: { id: true, userId: true, fnfDueOn: true } });
  const people = await loadHrOrgPeople(prisma, next.map((n) => n.userId));
  return {
    now: { open, lastDayThisMonth, settlementDueIn7Days: await prisma.hrExit.count({ where: soon }), settlementOverdue: await prisma.hrExit.count({ where: over }), clearanceLate: late.length },
    nearest: await nearestOf(wheres, { ...others, id: { in: late.map((l) => l.exitId) } }),
    nextSettlements: next.map((n) => ({ exitId: n.id, person: hrOrgPersonOf(people, n.userId)!, dueOn: dayOf(n.fnfDueOn!) }))
  };
}

async function leaversOf(period: HrExitPeriod, read?: ExitPeople) {
  const { people, leavers, second, interviewed } = await periodFacts(period, read);
  // A headcount after today would count what has not happened.
  const today = hrToday();
  const days = headcountDays(period).filter((d) => d <= today);
  return { interviewed, numbers: leaverNumbers(leavers, days.map((d) => headcountOn(people, d)), second) };
}

/* ---------- For the HR dashboard and reports (programme phase 9): the same figures, read more narrowly ---------- */

/** "2026-06": the attrition of the page for these twelve months, without what needs the interviews. */
export const getExitAttritionTenths = async (to: string, read?: ExitPeople): Promise<number | null> => (await leaversOf(exitPeriodOf(to), read)).numbers.attritionTenths;

/** The page's leavers for these twelve months. Interviews are opened only for the reasons; nothing else of the page is read. */
export async function getExitLeavers(to: string, withReasons: boolean) {
  const { interviewed, numbers } = await leaversOf(exitPeriodOf(to));
  return { ...numbers, reasons: withReasons ? await mainReasons(interviewed) : null };
}

/** The page's two settlement counts, and the nearest due date. */
export async function getSettlementsDue(viewer: { id: string }): Promise<{ soon: number; overdue: number; next: string | null }> {
  const { soon, over } = settlementWheres(viewer);
  const rows = await prisma.hrExit.findMany({ where: { OR: [soon, over] }, orderBy: { fnfDueOn: "asc" }, select: { fnfDueOn: true } });
  const overdue = rows.filter((r) => r.fnfDueOn! < hrToday()).length;
  return { soon: rows.length - overdue, overdue, next: rows[0] ? dayOf(rows[0].fnfDueOn!) : null };
}

export interface HrSettlementMonth {
  /** "2026-12". */
  month: string;
  due: number;
  onTime: number;
  late: number;
  unpaid: number;
}
/** By the month they were due in, both days included. Months without one are left out. */
export async function getSettlementMonths(from: string, to: string): Promise<HrSettlementMonth[]> {
  const rows = await prisma.hrExit.findMany({
    where: { status: { in: [...HR_EXIT_WORK_STATUSES] }, fnfDueOn: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) } },
    orderBy: { fnfDueOn: "asc" },
    select: { fnfDueOn: true, fnfPaidOn: true }
  });
  const months = new Map<string, HrSettlementMonth>();
  for (const { fnfDueOn, fnfPaidOn } of rows) {
    const key = dayOf(fnfDueOn!).slice(0, 7);
    const month = months.get(key) ?? { month: key, due: 0, onTime: 0, late: 0, unpaid: 0 };
    month.due += 1;
    if (fnfPaidOn === null) month.unpaid += 1;
    else if (fnfPaidOn <= fnfDueOn!) month.onTime += 1;
    else month.late += 1;
    months.set(key, month);
  }
  return [...months.values()];
}

async function numbersOf(viewer: HrExitActor, query: unknown): Promise<HrExitNumbers> {
  const period = exitPeriodOf(hrExitNumbersQuerySchema.parse(query).to);
  const { interviewed, numbers } = await leaversOf(period);
  return {
    from: period.from,
    to: period.to,
    today: dayOf(hrToday()),
    ...numbers,
    settlement: await settlementsOf(period),
    reasons: await mainReasons(interviewed),
    ...(await rightNow(viewer)),
    can: { export: true, themes: (await isHrmsModuleOn("offboarding")) && (await hrExitAiOn()).themes }
  };
}
export const getExitNumbers = numbersOf;

const groupLines = (title: string, g: HrHiddenCounts): Array<[string, string]> => {
  if (g.hidden) return [[title, "Too few people to show"]];
  return [...g.items.map((i): [string, string] => [`${title}: ${i.name}`, String(i.count)]), ...(g.others === null ? [] : [[`${title}: Others`, String(g.others)] as [string, string]])];
};

/** Exactly the figures of the page. */
export async function getExitNumbersCsv(actor: HrExitActor, query: unknown): Promise<{ name: string; text: string }> {
  const n = await numbersOf(actor, query);
  const lines: Array<[string, string]> = [
    ["Figure", "Value"],
    ["Period", `${n.from} to ${n.to}`],
    ["Leavers", String(n.leavers)],
    ["Resigned", String(n.resigned)],
    ["Average headcount", String(n.averageHeadcount)],
    ["Attrition", n.attritionTenths === null ? "" : `${Math.floor(n.attritionTenths / 10)}.${n.attritionTenths % 10}%`],
    ["Left within a year", String(n.early)],
    ["Settlements measured", String(n.settlement.measured)],
    ["Settlements paid on time", String(n.settlement.onTime)],
    ...groupLines("Main reason", n.reasons),
    ...groupLines("Department", n.departments)
  ];
  await audit(actor.id, "hr.exit_numbers_exported", "HrExit", undefined, { from: n.from, to: n.to, rows: lines.length - 1 }, ipOf(actor));
  return { name: `exit-numbers-${n.to}.csv`, text: UTF8_BOM + lines.map((cells) => cells.map((cell) => csvCell(cell)).join(",") + CSV_EOL).join("") };
}
