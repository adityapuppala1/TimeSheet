/** Everything after "accepted" on one page (programme phase 8), each part only for who may see it, and the list of leavers. */
import type { Prisma } from "@prisma/client";
import {
  HR_EXIT_WORK_PAGE_SIZE,
  hrExitWorkFilters,
  hrStrictObject,
  type HrClearanceArea,
  type HrExitLetter,
  type HrExitStatus,
  type HrExitWork,
  type HrExitWorkFilter,
  type HrExitWorkList,
  type HrExitWorkRow
} from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { activeHrPeople } from "../hr-support/people.js";
import { hrDaysAfter } from "../hr-working-days.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { areasAsked, dayOf, dayOrNull, EXIT_WORK_SELECT, HR_EXIT_WORK_STATUSES, leaverFacts, loadExitSight, loadLeavers, manages, momentDay, namedPeopleOf, ownersOfAreas, reads, type ExitSight, type ExitWorkRow } from "./access.js";
import { clearanceViewOf } from "./clearance.js";
import { returnedEquipment } from "./done-items.js";
import { handoverCounts, handoverLines } from "./handover-lines.js";
import { hrHandoverLeft } from "./handover-left.js";
import { dayAndMonth } from "./open-items.js";
import { exitPositionOf } from "./position.js";
import { getHrExitSettings, readClearanceRules, type HrExitActor } from "./settings.js";
import { seesSettlement, settlementStateOf, settlementViewOf } from "./settlement.js";

type Tx = Prisma.TransactionClient;

const LETTER_KINDS = ["RELIEVING", "EXPERIENCE"] as const;
/** The newest version of each letter. Whether the letter itself may be read is the letter routes' to say (it can hold pay). */
async function lettersOf(db: Tx, sight: ExitSight): Promise<HrExitLetter[]> {
  const rows = await db.hrLetter.findMany({ where: { userId: sight.leaver.id, kind: { in: [...LETTER_KINDS] }, erasedAt: null }, orderBy: [{ createdAt: "desc" }, { version: "desc" }], select: { id: true, code: true, kind: true, status: true, issuedAt: true, issuedById: true } });
  const people = await loadHrOrgPeople(db, rows.map((r) => r.issuedById));
  const on = await isHrmsModuleOn("onboarding");
  const { lastWorkingDate, erasedAt } = sight.exit;
  const early = hrToday() < lastWorkingDate;
  return LETTER_KINDS.map((kind) => {
    const row = rows.find((r) => r.kind === kind);
    const make = sight.manages && on && erasedAt === null && row === undefined;
    const why = early && row?.status !== "ISSUED" ? `The last working day is ${dayAndMonth(lastWorkingDate)}. It can be issued from then on.` : null;
    return { kind, letter: row ? { id: row.id, code: row.code, status: row.status, issuedAt: row.issuedAt ? momentDay(row.issuedAt) : null, issuedBy: hrOrgPersonOf(people, row.issuedById) } : null, can: { make, open: row !== undefined }, why };
  });
}

/** HR, and the area that takes the equipment back. */
const seesEquipment = (sight: ExitSight) => sight.hr || (sight.rules?.areas ?? []).some((a) => a.checks.includes("ASSETS") && sight.mine.includes(a.area));

export async function getExitWork(viewer: HrExitActor, exitId: string): Promise<HrExitWork> {
  const db = prisma;
  const sight = await loadExitSight(viewer, exitId);
  const { exit, leaver } = sight;
  const settings = await getHrExitSettings();
  const { areas, cleared } = await clearanceViewOf(db, viewer, sight);
  const handover = sight.hr || sight.manager;
  return {
    exitId: exit.id,
    seen: exit.settlementVersion,
    person: sight.person,
    ...(await leaverFacts(db, sight)),
    department: leaver.department,
    status: exit.status as HrExitStatus,
    lastWorkingDate: dayOf(exit.lastWorkingDate),
    today: dayOf(hrToday()),
    hr: sight.hr,
    areas,
    cleared,
    settlement: await settlementViewOf(db, viewer, sight, settings),
    handover: handover ? handoverCounts((await handoverLines(db, exit)).lines) : null,
    position: await exitPositionOf(db, viewer, sight),
    equipmentReturned: seesEquipment(sight) ? await returnedEquipment(db, sight) : null,
    letters: sight.hr ? await lettersOf(db, sight) : null,
    can: { startClearance: sight.manages && settings.clearanceOn && sight.rules === null && (await isHrmsModuleOn("offboarding")) }
  };
}

/* ---------- The list ---------- */

const listQuerySchema = hrStrictObject({
  filter: z.enum(hrExitWorkFilters).optional(),
  page: z.string().regex(/^[1-9]\d{0,4}$/, "Choose a page.").optional()
});
/** Older exits are on the Exits page. */
const LIST_DAYS = 1096;

interface Found {
  row: HrExitWorkRow;
  mine: boolean;
  open: boolean;
  settling: boolean;
}
const matches = (f: Found, filter: HrExitWorkFilter) => ({ MINE: f.mine, OPEN: f.open, SETTLEMENT: f.settling, DONE: !f.open })[filter];

type Dated = ExitWorkRow & { lastWorkingDate: Date };
async function visibleExits(viewer: HrExitActor): Promise<Dated[]> {
  const rows = await prisma.hrExit.findMany({
    where: { status: { in: [...HR_EXIT_WORK_STATUSES] }, lastWorkingDate: { gte: hrDaysAfter(hrToday(), -LIST_DAYS) }, erasedAt: null, userId: { not: viewer.id } },
    select: EXIT_WORK_SELECT,
    orderBy: [{ lastWorkingDate: "asc" }, { id: "asc" }]
  });
  return rows.filter((r): r is Dated => r.lastWorkingDate !== null);
}

async function foundExits(viewer: HrExitActor): Promise<Found[]> {
  const all = await visibleExits(viewer);
  const leavers = await loadLeavers(prisma, all.map((e) => e.userId));
  const rulesOf = new Map(all.map((e) => [e.id, readClearanceRules(e.clearanceRules)]));
  const active = await activeHrPeople(prisma, [...rulesOf.values()].flatMap(namedPeopleOf));
  const hr = reads(viewer);
  const signsAll = manages(viewer);
  const seen = all.flatMap((exit) => {
    const leaver = leavers.get(exit.userId);
    if (!leaver) return [];
    const owners = ownersOfAreas(rulesOf.get(exit.id) ?? null, leaver, active);
    const own = [...owners].filter(([, ids]) => ids.some((id) => sameUserId(id, viewer.id))).map(([area]) => area);
    const manager = leaver.managerId !== null && sameUserId(leaver.managerId, viewer.id);
    return hr || manager || (own.length > 0 && areasAsked(exit, rulesOf.get(exit.id) ?? null)) ? [{ exit, leaver, owners, own, manager }] : [];
  });
  const exits = seen.map((s) => s.exit);
  const rows = await prisma.hrExitClearance.findMany({ where: { exitId: { in: exits.map((e) => e.id) } }, select: { exitId: true, area: true, state: true } });
  const left = await hrHandoverLeft(prisma, seen.filter((s) => s.manager).map(({ exit }) => ({ exitId: exit.id, userId: exit.userId })));
  const people = await loadHrOrgPeople(prisma, seen.map((s) => s.leaver.id));
  const { settlementWarnDays } = await getHrExitSettings();
  return seen.map(({ exit, leaver, owners, own, manager }): Found => {
    // Rows without rules cannot be: they are made in one transaction.
    const areas = owners.size === 0 ? [] : rows.filter((r) => r.exitId === exit.id);
    const waits = (area: HrClearanceArea) => own.includes(area) || (signsAll && (owners.get(area) ?? []).length === 0);
    const waiting = areas.filter((r) => r.state === "OPEN" && waits(r.area as HrClearanceArea)).map((r) => r.area as HrClearanceArea);
    const handover = manager && (left.get(exit.userId) ?? 0) > 0;
    const done = areas.filter((r) => r.state !== "OPEN").length;
    const unpaid = exit.fnfDueOn !== null && exit.fnfPaidOn === null;
    const settlement = seesSettlement({ hr, mine: own }) ? { state: settlementStateOf(exit, settlementWarnDays), dueOn: dayOrNull(exit.fnfDueOn) } : null;
    return {
      row: { exitId: exit.id, person: people.get(leaver.id)!, designation: leaver.designation, lastWorkingDate: dayOf(exit.lastWorkingDate), areas: waiting, handover, cleared: { done, total: areas.length }, settlement },
      mine: waiting.length > 0 || handover,
      // Without sight of the settlement, a reader only sees whether the exit and its areas are over.
      open: exit.status !== "COMPLETED" || done < areas.length || (settlement !== null && unpaid),
      settling: settlement !== null && unpaid
    };
  });
}

export async function listExitWork(viewer: HrExitActor, query: unknown): Promise<HrExitWorkList> {
  const { filter = "MINE", page: asked = "1" } = listQuerySchema.parse(query);
  const page = Number(asked);
  const found = await foundExits(viewer);
  const chosen = found.filter((f) => matches(f, filter));
  // Finished ones: the latest first.
  if (filter === "DONE") chosen.reverse();
  const from = (page - 1) * HR_EXIT_WORK_PAGE_SIZE;
  return { items: chosen.slice(from, from + HR_EXIT_WORK_PAGE_SIZE).map((f) => f.row), total: chosen.length, page, mine: found.filter((f) => f.mine).length, today: dayOf(hrToday()) };
}
