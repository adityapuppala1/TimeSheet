/** What the pay review pages show (programme phase 8 D20): the list, one review, its lines and the file. */
import {
  HR_PAY_DECISION_LABELS,
  HR_PAY_PAGE_SIZE,
  HR_PAY_ROW_PROBLEM_TEXT,
  formatHrPayChange,
  hrPayBasic,
  hrPayChange,
  hrPayLineFilters,
  hrPayRoundStatuses,
  hrPayTotal,
  type HrOrgPerson,
  type HrPayLineFilter,
  type HrPayLineSaved,
  type HrPayRoundKind,
  type HrPayRoundLine,
  type HrPayRoundLines,
  type HrPayRoundList,
  type HrPayRoundStatus,
  type HrPayRoundView
} from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { CSV_EOL, csvCell, UTF8_BOM } from "../../utils/csv.js";
import { auditTx } from "../audit.service.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { hrOrgPersonOf, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { PERSON as PLACE_PERSON, placesOf } from "../hr-performance/people.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { seesRounds, seesTeamPay, type HrPayActor } from "./access.js";
import { payApprovers } from "./approvers.js";
import { payNotFound } from "./errors.js";
import { payPage } from "./people.js";
import { readRatings } from "./ratings.js";
import { dayKey } from "./records.js";
import { mayWriteLines, payRoundSight, payRoundStaff, readableLines, teamIds, type PayRoundSight } from "./round-access.js";
import { changesOf, excludedFromRound, waitingRounds, type PayLine, type PayRound } from "./round-data.js";
import { isPayChange, payRoundCounts, payRoundMoney } from "./round-rules.js";
import { getHrPaySettings } from "./settings.js";

/* ---------- The list ---------- */

const listSchema = z.strictObject({ status: z.enum(hrPayRoundStatuses).optional(), page: payPage });

/** WAITING is not stored: it is a draft with a request that waits. */
function statusWhere(status: HrPayRoundStatus | undefined, waiting: readonly string[]): Prisma.HrPayRoundWhereInput {
  if (status === undefined) return {};
  if (status === "WAITING") return { status: "DRAFT", id: { in: [...waiting] } };
  return status === "DRAFT" ? { status, id: { notIn: [...waiting] } } : { status };
}

export async function listPayRounds(actor: HrPayActor, query: unknown): Promise<HrPayRoundList> {
  const { status, page } = listSchema.parse(query);
  await assertHrmsModuleEnabled("pay");
  const settings = await getHrPaySettings();
  const staff = seesRounds(actor, settings);
  const team = !staff && seesTeamPay(actor, settings) ? await teamIds(actor.id) : [];
  // The refusal of every other pay page, also for somebody without a team.
  if (!staff && team.length === 0) throw payNotFound();
  // Nobody's own line is counted for them: that it is decided is not theirs to know.
  const lineWhere: Prisma.HrPayRoundLineWhereInput = { userId: staff ? { not: actor.id } : { in: team } };
  const mine = staff ? {} : { managersPropose: true, askedAt: { not: null }, id: { in: (await prisma.hrPayRoundLine.findMany({ where: lineWhere, select: { roundId: true }, distinct: ["roundId"] })).map((l) => l.roundId) } };
  const waiting = await waitingRounds(prisma);
  const where: Prisma.HrPayRoundWhereInput = { AND: [mine, statusWhere(status, [...waiting.keys()])] };
  const select = { id: true, name: true, kind: true, status: true, effectiveFrom: true, cycleId: true, proposeBy: true } as const;
  const [total, rows] = await Promise.all([
    prisma.hrPayRound.count({ where }),
    prisma.hrPayRound.findMany({ where, select, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (page - 1) * HR_PAY_PAGE_SIZE, take: HR_PAY_PAGE_SIZE })
  ]);
  const [lines, cycles] = await Promise.all([
    prisma.hrPayRoundLine.groupBy({ by: ["roundId", "decision"], where: { AND: [lineWhere, { roundId: { in: rows.map((r) => r.id) } }] }, _count: { _all: true } }),
    prisma.hrPerfCycle.findMany({ where: { id: { in: rows.flatMap((r) => r.cycleId ?? []) } }, select: { id: true, name: true } })
  ]);
  const cycleOf = new Map(cycles.map((c) => [c.id, c]));
  const count = (roundId: string, decision?: string) => lines.filter((l) => l.roundId === roundId && (decision === undefined || l.decision === decision)).reduce((n, l) => n + l._count._all, 0);
  return {
    items: rows.map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind as HrPayRoundKind,
      status: waiting.has(r.id) && r.status === "DRAFT" ? "WAITING" : (r.status as HrPayRoundStatus),
      effectiveFrom: dayKey(r.effectiveFrom),
      cycle: cycleOf.get(r.cycleId ?? "") ?? null,
      people: count(r.id),
      open: count(r.id, "OPEN"),
      proposeBy: r.proposeBy === null ? null : dayKey(r.proposeBy)
    })),
    total,
    page
  };
}

/* ---------- One review ---------- */

function canOf(actor: HrPayActor, sight: PayRoundSight, lines: readonly PayLine[]): HrPayRoundView["can"] {
  const { round, settings, staff } = sight;
  const draft = staff && round.status === "DRAFT";
  const edit = draft && !sight.ownLine;
  const today = dayKey(hrToday());
  const askable = settings.managersSeePay && lines.some((l) => l.decision === "OPEN" && l.managerId !== null) && round.managersPropose && round.proposeBy !== null && today <= round.proposeBy && (round.askedAt === null || hrChecklistToday(round.askedAt) < today);
  const ready = !lines.some((l) => l.decision === "OPEN" || l.problem !== null) && changesOf(lines).length > 0;
  return {
    edit,
    lines: mayWriteLines(sight),
    ask: draft && askable,
    submit: edit && ready,
    withdraw: round.waiting !== null && sameUserId(round.waiting.makerId, actor.id),
    cancel: draft,
    load: draft && round.kind === "LOAD",
    export: staff
  };
}

/** Totals for whoever sees every line. A manager sees their team's; somebody in the review could work out their own raise from the rest. */
const seesTotals = (sight: PayRoundSight) => sight.staff && !sight.ownLine;

async function approversOf(actor: HrPayActor, round: PayRound) {
  const lines = await prisma.hrPayRoundLine.findMany({ where: { roundId: round.id }, select: { userId: true, writerIds: true } });
  const excluded = await excludedFromRound(prisma, round, lines.map((l) => ({ userId: l.userId, writerIds: l.writerIds as string[] })));
  return payApprovers([...excluded, actor.id]);
}

export async function viewPayRound(actor: HrPayActor, sight: PayRoundSight): Promise<HrPayRoundView> {
  const { round, settings, staff } = sight;
  const totals = seesTotals(sight);
  const lines = await readableLines(actor, sight);
  const said = lines.filter((l) => !l.hidden);
  const [people, cycle, departments, approvers] = await Promise.all([
    loadHrOrgPeople(prisma, [round.createdById, round.approvedById, round.waiting?.makerId ?? null]),
    round.cycleId === null ? null : prisma.hrPerfCycle.findUnique({ where: { id: round.cycleId }, select: { id: true, name: true } }),
    prisma.hrDepartment.findMany({ where: { id: { in: round.departmentIds } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    staff ? approversOf(actor, round) : []
  ]);
  return {
    id: round.id,
    name: round.name,
    kind: round.kind,
    status: round.status,
    effectiveFrom: round.effectiveFrom,
    cycle,
    people: lines.length,
    open: said.filter((l) => l.decision === "OPEN").length,
    proposeBy: round.proposeBy,
    seen: round.version,
    currency: round.currency as HrPayRoundView["currency"],
    managersPropose: round.managersPropose,
    askedAt: round.askedAt === null ? null : hrChecklistToday(round.askedAt),
    ownLine: sight.ownLine,
    money: totals ? payRoundMoney(lines, round.budget) : null,
    counts: payRoundCounts(said, settings.minBasicPercent),
    departments: staff ? departments : [],
    components: staff ? settings.components : [],
    approvers,
    // That there is a note says that the budget is exceeded.
    overBudgetNote: totals ? round.overBudgetNote : "",
    waiting: round.waiting ? { requestId: round.waiting.id, since: hrChecklistToday(round.waiting.createdAt), by: hrOrgPersonOf(people, round.waiting.makerId) } : null,
    createdBy: hrOrgPersonOf(people, round.createdById),
    approvedBy: hrOrgPersonOf(people, round.approvedById),
    approvedAt: round.approvedAt === null ? null : hrChecklistToday(round.approvedAt),
    can: canOf(actor, sight, lines)
  };
}

export async function getPayRound(actor: HrPayActor, id: string): Promise<HrPayRoundView> {
  await assertHrmsModuleEnabled("pay");
  return viewPayRound(actor, await payRoundSight(actor, id));
}

/* ---------- Its lines ---------- */

interface LinePerson {
  person: HrOrgPerson;
  employeeCode: string | null;
  designation: string;
  department: string;
  departmentId: string | null;
}
async function linePeople(lines: readonly PayLine[]): Promise<{ of: (l: PayLine) => LinePerson; people: ReadonlyMap<string, HrOrgPerson>; under: (ids: readonly string[]) => Set<string> }> {
  const rows = await prisma.user.findMany({ where: { id: { in: lines.map((l) => l.userId) } }, select: { ...PLACE_PERSON, employeeCode: true } });
  const [{ places, under }, people] = await Promise.all([placesOf(prisma, rows), loadHrOrgPeople(prisma, lines.flatMap((l) => [l.userId, l.managerId, ...l.writerIds]))]);
  const rowOf = new Map(rows.map((r) => [r.id, r]));
  return {
    people,
    under,
    of: (l) => {
      const row = rowOf.get(l.userId);
      const place = places.get(l.userId);
      return { person: hrOrgPersonOf(people, l.userId)!, employeeCode: row?.employeeCode ?? null, designation: row?.designation ?? "", department: place?.departmentName ?? "", departmentId: place?.departmentId ?? null };
    }
  };
}

function figuresOf(line: PayLine, minBasicPercent: number): Pick<HrPayRoundLine, "current" | "pay" | "total" | "change" | "basicOk"> {
  const { current, pay } = line;
  const total = pay === null ? null : hrPayTotal(pay);
  const comparable = current !== null && pay !== null && current.pay.currency === pay.currency;
  return {
    current: current && { pay: current.pay, total: current.total, since: current.effectiveFrom },
    pay,
    total,
    change: comparable && total !== null ? hrPayChange(current.total, total) : null,
    basicOk: pay === null ? null : hrPayBasic(pay, minBasicPercent).ok
  };
}

/** For the lines of one page: ratings and designations are read for these only. */
async function lineViews(actor: HrPayActor, sight: PayRoundSight, lines: readonly PayLine[], about: Awaited<ReturnType<typeof linePeople>>): Promise<HrPayRoundLine[]> {
  const [ratings, designations] = await Promise.all([
    readRatings(actor, sight.round.cycleId, lines.map((l) => l.userId)),
    prisma.hrDesignation.findMany({ where: { id: { in: lines.flatMap((l) => l.designationId ?? []) } }, select: { id: true, name: true } })
  ]);
  const designationOf = new Map(designations.map((d) => [d.id, d]));
  const write = mayWriteLines(sight);
  return lines.map((l) => {
    const { person, employeeCode, designation, department } = about.of(l);
    const review = ratings.get(l.userId);
    return {
      id: l.id,
      seen: l.version,
      person,
      employeeCode,
      designation,
      department,
      manager: hrOrgPersonOf(about.people, l.managerId),
      rating: review?.rating ?? null,
      promotionSuggested: review?.promotion ?? null,
      decision: l.decision,
      ...figuresOf(l, sight.settings.minBasicPercent),
      newDesignation: designationOf.get(l.designationId ?? "") ?? null,
      note: l.note,
      proposedBy: hrOrgPersonOf(about.people, l.writerIds.at(-1) ?? null),
      problem: l.problem ?? l.leftOut,
      applied: l.applied,
      ...(l.hidden && { hidden: true }),
      can: { edit: write && !l.hidden, refresh: write && l.problem === "PAY_CHANGED" && sight.round.kind === "REVIEW" }
    };
  });
}

const FILTERS: Record<HrPayLineFilter, (l: PayLine) => boolean> = {
  ALL: () => true,
  OPEN: (l) => l.decision === "OPEN" && !l.hidden,
  RAISE: (l) => l.decision === "RAISE",
  PROMOTION: (l) => l.decision === "PROMOTION",
  NO_CHANGE: (l) => l.decision === "NO_CHANGE",
  PROBLEM: (l) => l.problem !== null,
  LEFT_OUT: (l) => l.leftOut !== null
};
const linesSchema = z.strictObject({ filter: z.enum(hrPayLineFilters).optional(), departmentId: z.string().max(191).optional(), q: z.string().trim().max(100).optional(), page: payPage });

/** The controller records the opening before it answers. */
export async function listPayLines(actor: HrPayActor, id: string, query: unknown): Promise<HrPayRoundLines> {
  const { filter = "ALL", departmentId = "", q = "", page } = linesSchema.parse(query);
  await assertHrmsModuleEnabled("pay");
  const sight = await payRoundSight(actor, id);
  const lines = (await readableLines(actor, sight)).filter(FILTERS[filter]);
  const about = await linePeople(lines);
  const departments = departmentId === "" ? null : about.under([departmentId]);
  const wanted = q.toLowerCase();
  const found = lines
    .map((line) => ({ line, who: about.of(line) }))
    .filter(({ who }) => (departments === null || departments.has(who.departmentId ?? "")) && (who.person.name.toLowerCase().includes(wanted) || (who.employeeCode ?? "").toLowerCase().includes(wanted)))
    .sort((a, b) => a.who.person.name.localeCompare(b.who.person.name) || a.line.id.localeCompare(b.line.id));
  const shown = found.slice((page - 1) * HR_PAY_PAGE_SIZE, page * HR_PAY_PAGE_SIZE).map((f) => f.line);
  return { items: await lineViews(actor, sight, shown, about), total: found.length, page };
}

/** What a write changed of the review, as this reader may see it. A manager gets their own team's counts and no money. */
function savedRound(sight: PayRoundSight, lines: readonly PayLine[]): HrPayLineSaved["round"] {
  const said = lines.filter((l) => !l.hidden);
  return {
    seen: sight.round.version,
    money: seesTotals(sight) ? payRoundMoney(lines, sight.round.budget) : null,
    counts: payRoundCounts(said, sight.settings.minBasicPercent),
    open: said.filter((l) => l.decision === "OPEN").length
  };
}

export async function savedLine(actor: HrPayActor, roundId: string, lineId: string): Promise<HrPayLineSaved> {
  const sight = await payRoundSight(actor, roundId);
  const lines = await readableLines(actor, sight);
  const line = lines.find((l) => l.id === lineId);
  if (!line) throw payNotFound();
  const [view] = await lineViews(actor, sight, [line], await linePeople([line]));
  return { line: view, round: savedRound(sight, lines) };
}

/** After many lines at once: one reading of the review, however many were saved. */
export async function savedLines(actor: HrPayActor, roundId: string): Promise<HrPayLineSaved["round"]> {
  const sight = await payRoundSight(actor, roundId);
  return savedRound(sight, await readableLines(actor, sight));
}

/* ---------- The file ---------- */

const HEAD = ["Employee code", "Name", "Designation", "Department", "Manager", "Currency", "Pay now", "Since", "Decision", "New pay", "Change", "New designation", "Note", "Problem"];
const stateText = (round: PayRound, l: HrPayRoundLine) => (l.problem === null ? "" : HR_PAY_ROW_PROBLEM_TEXT[l.problem]) || (round.stored === "DONE" && isPayChange(l.decision) && l.applied !== true ? "Not applied" : "");

/** The audit row is written first: a file that cannot be recorded is not given out. */
export async function exportPayLines(actor: HrPayActor, id: string): Promise<{ name: string; text: string }> {
  await assertHrmsModuleEnabled("pay");
  const sight = await payRoundStaff(actor, id);
  const lines = await readableLines(actor, sight);
  const views = (await lineViews(actor, sight, lines, await linePeople(lines))).sort((a, b) => a.person.name.localeCompare(b.person.name));
  await auditTx(prisma, actor.id, "hr.pay_review_exported", "HrPayRound", sight.round.id, { rows: views.length }, ipOf(actor));
  const rows = views.map((l) => [
    l.employeeCode,
    l.person.name,
    l.designation,
    l.department,
    l.manager?.name,
    sight.round.currency,
    l.current?.pay.currency === sight.round.currency ? l.current.total : "",
    l.current?.since,
    HR_PAY_DECISION_LABELS[l.decision],
    l.total,
    l.change === null ? "" : formatHrPayChange(l.change),
    l.newDesignation?.name,
    l.note,
    stateText(sight.round, l)
  ]);
  return { name: "pay-review.csv", text: UTF8_BOM + [HEAD, ...rows].map((cells) => cells.map((cell) => csvCell(cell)).join(",") + CSV_EOL).join("") };
}
