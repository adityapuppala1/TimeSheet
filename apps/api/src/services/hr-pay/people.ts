/** The list of people for pay (programme phase 8 D17): who has a record, who waits. No amount is read, let alone sent. */
import type { Prisma } from "@prisma/client";
import { canChangeHrSettings, HR_PAY_PAGE_SIZE, hrPayListFilters, type HrPayListFilter, type HrPayPeople, type HrPayPersonRow } from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { PERSON as PLACE_PERSON, placesOf } from "../hr-performance/people.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { payStaff, type HrPayActor } from "./access.js";
import { dayKey } from "./records.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

/** Express query values: whole numbers as text. */
export const payPage = z.string().regex(/^[1-9]\d{0,5}$/).optional().transform((v) => (v === undefined ? 1 : Number(v)));
const querySchema = z.strictObject({ filter: z.enum(hrPayListFilters).optional(), q: z.string().trim().max(100).optional(), departmentId: z.string().max(191).optional(), page: payPage });

/** Of these people, those with a pay change that waits for a decision. */
export async function waitingPayFor(db: Tx, userIds: readonly string[]): Promise<Set<string>> {
  const rows = await db.hrChangeRequest.findMany({ where: { kind: "PAY_RECORD", status: "PENDING", expiresAt: { gt: new Date() }, subjectUserId: { in: [...userIds] } }, select: { subjectUserId: true } });
  return new Set(rows.map((r) => r.subjectUserId));
}

const SELECT = { ...PLACE_PERSON, name: true, avatarUrl: true, employeeCode: true } as const satisfies Prisma.UserSelect;

const FILTERS: Record<HrPayListFilter, (r: HrPayPersonRow) => boolean> = {
  ALL: () => true,
  MISSING: (r) => r.since === null && r.upcomingFrom === null,
  WAITING: (r) => r.waiting,
  UPCOMING: (r) => r.upcomingFrom !== null
};

export async function listPayPeople(actor: HrPayActor, query: unknown): Promise<HrPayPeople> {
  const { filter = "ALL", q = "", departmentId = "", page } = querySchema.parse(query);
  await assertHrmsModuleEnabled("pay");
  await payStaff(actor);
  const people = await prisma.user.findMany({ where: ACTIVE_EMPLOYEE_WHERE, select: SELECT, orderBy: [{ name: "asc" }, { id: "asc" }] });
  const ids = people.map((p) => p.id);
  const today = dayKey(hrToday());
  const [{ places, under }, records, waiting] = await Promise.all([
    placesOf(prisma, people),
    prisma.hrPayRecord.findMany({ where: { liveKey: { not: null }, erasedAt: null }, select: { userId: true, effectiveFrom: true }, orderBy: { effectiveFrom: "asc" } }),
    waitingPayFor(prisma, ids)
  ]);
  const since = new Map<string, string>();
  const upcoming = new Map<string, string>();
  for (const r of records) {
    const day = dayKey(r.effectiveFrom);
    if (day <= today) since.set(r.userId, day);
    else if (!upcoming.has(r.userId)) upcoming.set(r.userId, day);
  }
  // About themselves a reader learns nothing here that "My pay" does not say: not that a change waits, nor that one is coming.
  const own = (id: string) => sameUserId(id, actor.id);
  const all = people.map((p): HrPayPersonRow => ({
    person: { id: p.id, name: p.name, avatarUrl: p.avatarUrl, active: true },
    employeeCode: p.employeeCode,
    designation: p.designation ?? "",
    department: places.get(p.id)?.departmentName ?? "",
    since: since.get(p.id) ?? null,
    upcomingFrom: own(p.id) ? null : (upcoming.get(p.id) ?? null),
    waiting: !own(p.id) && waiting.has(p.id)
  }));
  const wanted = q.toLowerCase();
  const departments = departmentId === "" ? null : under([departmentId]);
  const inDepartment = (id: string) => departments === null || departments.has(places.get(id)?.departmentId ?? "");
  const found = all.filter((r) => FILTERS[filter](r) && inDepartment(r.person.id) && (wanted === "" || r.person.name.toLowerCase().includes(wanted) || (r.employeeCode ?? "").toLowerCase().includes(wanted)));
  const countOf = (key: HrPayListFilter) => all.filter(FILTERS[key]).length;
  return {
    items: found.slice((page - 1) * HR_PAY_PAGE_SIZE, page * HR_PAY_PAGE_SIZE),
    total: found.length,
    page,
    numbers: { people: all.length, missing: countOf("MISSING"), waiting: countOf("WAITING"), upcoming: countOf("UPCOMING") },
    can: { round: true, load: true, configure: canChangeHrSettings(actor) }
  };
}
