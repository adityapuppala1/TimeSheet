/** HR cases as each side sees them (programme phase 7 D6, D8). Internal notes and escalations never reach the person, in any part of a view. */
import {
  HR_CASE_PAGE_SIZE,
  hrCaseListStates,
  type HrCaseEventKind,
  type HrCaseFileView,
  type HrCaseList,
  type HrCaseListState,
  type HrCasePriority,
  type HrCaseRow,
  type HrCaseStatus,
  type HrCaseView,
  type HrHelpdeskSettingsInput,
  type HrOrgPerson
} from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { addDaysKey } from "../leave-calc.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { hrSupportAiOn } from "../hr-organisation/ai-features.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { openHrText } from "../hr-support/seal.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { assignableTo, caseForbidden, deskCasesWhere, isOnDesk, loadCaseFor, type HrCaseRecord, type HrCaseSide } from "./access.js";
import { markCaseSeen, readCaseEvents, readCaseFiles } from "./case-records.js";
import { getHrHelpdeskSettings, hrCaseCategoryNamed, hrCaseCategoryOf } from "./settings.js";

/** Somebody works on it. */
export const HR_CASE_LIVE = ["NEW", "ASSIGNED", "WAITING"] as const satisfies readonly HrCaseStatus[];
export const isLive = (status: string) => (HR_CASE_LIVE as readonly string[]).includes(status);

const DESK_ONLY: ReadonlySet<HrCaseEventKind> = new Set(["NOTE", "ESCALATED"]);

const newsOf = (c: HrCaseRecord, side: HrCaseSide) => (side === "person" ? c.personNewsAt : c.deskNewsAt);

function rowOf(c: HrCaseRecord, side: HrCaseSide, settings: HrHelpdeskSettingsInput, people: ReadonlyMap<string, HrOrgPerson>, seenAt: Date | undefined, now: Date): HrCaseRow {
  const news = newsOf(c, side);
  return {
    id: c.id,
    code: c.code,
    subject: c.subject,
    category: hrCaseCategoryNamed(settings, c.categoryId),
    priority: c.priority as HrCasePriority,
    status: c.status as HrCaseStatus,
    person: hrOrgPersonOf(people, c.personId),
    assignee: hrOrgPersonOf(people, c.assigneeId),
    createdAt: c.createdAt.toISOString(),
    // The last thing this side can see: a note must not show in the person's list as a change.
    updatedAt: (news ?? c.createdAt).toISOString(),
    dueAt: c.dueAt?.toISOString() ?? null,
    overdue: c.dueAt !== null && c.dueAt < now,
    resolvedAt: c.resolvedAt?.toISOString() ?? null,
    closedAt: c.closedAt?.toISOString() ?? null,
    unread: news !== null && (seenAt === undefined || seenAt < news)
  };
}

async function rowsOf(rows: readonly HrCaseRecord[], viewerId: string, settings: HrHelpdeskSettingsInput, side: HrCaseSide): Promise<HrCaseRow[]> {
  const [people, seen] = await Promise.all([
    loadHrOrgPeople(prisma, rows.flatMap((c) => [c.personId, c.assigneeId])),
    prisma.hrCaseSeen.findMany({ where: { personId: viewerId, caseId: { in: rows.map((c) => c.id) } }, select: { caseId: true, seenAt: true } })
  ]);
  const seenAt = new Map(seen.map((s) => [s.caseId, s.seenAt]));
  const now = new Date();
  return rows.map((c) => rowOf(c, side, settings, people, seenAt.get(c.id), now));
}

/* ---------- Lists ---------- */

const pageParam = z
  .string()
  .regex(/^[1-9]\d{0,4}$/)
  .optional()
  .transform((p) => (p === undefined ? 1 : parseInt(p, 10)));
const mineQuery = z.object({ page: pageParam });
const deskQuery = z.object({ state: z.enum(hrCaseListStates).default("OPEN"), categoryId: z.string().max(40).optional(), q: z.string().trim().max(120).optional(), page: pageParam });

async function pageOf(where: Prisma.HrCaseWhereInput, orderBy: Prisma.HrCaseOrderByWithRelationInput[], page: number, viewerId: string, settings: HrHelpdeskSettingsInput, side: HrCaseSide): Promise<HrCaseList> {
  const [total, rows] = await Promise.all([prisma.hrCase.count({ where }), prisma.hrCase.findMany({ where, orderBy, skip: (page - 1) * HR_CASE_PAGE_SIZE, take: HR_CASE_PAGE_SIZE })]);
  return { items: await rowsOf(rows, viewerId, settings, side), total, page };
}

const NEWEST: Prisma.HrCaseOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];

export async function listMyHrCases(actor: HrHiringActor, query: unknown): Promise<HrCaseList> {
  const { page } = mineQuery.parse(query);
  return pageOf({ personId: actor.id, erasedAt: null }, NEWEST, page, actor.id, await getHrHelpdeskSettings(), "person");
}

function stateWhere(state: HrCaseListState, actorId: string, now: Date): Prisma.HrCaseWhereInput {
  const live = { in: [...HR_CASE_LIVE] };
  const filters: Record<HrCaseListState, Prisma.HrCaseWhereInput> = {
    MINE: { assigneeId: actorId, status: { not: "CLOSED" } },
    UNASSIGNED: { assigneeId: null, status: live },
    OPEN: { status: live },
    OVERDUE: { status: live, dueAt: { lt: now } },
    WAITING: { status: "WAITING" },
    RESOLVED: { status: "RESOLVED" },
    CLOSED: { status: "CLOSED" },
    ALL: {}
  };
  return filters[state];
}

export async function listHrCases(actor: HrHiringActor, query: unknown): Promise<HrCaseList> {
  const { state, categoryId, q, page } = deskQuery.parse(query);
  const settings = await getHrHelpdeskSettings();
  if (!(await isOnDesk(actor, settings))) throw caseForbidden();
  const where: Prisma.HrCaseWhereInput = {
    AND: [deskCasesWhere(actor, settings), stateWhere(state, actor.id, new Date()), categoryId ? { categoryId } : {}, q ? { OR: [{ code: { contains: q } }, { subject: { contains: q } }] } : {}]
  };
  return pageOf(where, state === "OVERDUE" ? [{ dueAt: "asc" }, { id: "asc" }] : NEWEST, page, actor.id, settings, "desk");
}

/* ---------- One case ---------- */

/** The last day a closed case can be reopened. */
export const reopenUntilOf = (c: Pick<HrCaseRecord, "status" | "closedAt">, reopenDays: number): string | null => (c.status === "CLOSED" && c.closedAt ? addDaysKey(hrChecklistToday(c.closedAt), reopenDays) : null);

interface CanFacts {
  c: HrCaseRecord;
  side: HrCaseSide;
  moduleOn: boolean;
  reopenUntil: string | null;
  draftReply: boolean;
}
function canOf({ c, side, moduleOn, reopenUntil, draftReply }: CanFacts): HrCaseView["can"] {
  const desk = side === "desk";
  const live = isLive(c.status);
  const closed = c.status === "CLOSED";
  const work = desk && live;
  return {
    reply: !closed,
    note: desk && !closed,
    assign: work && moduleOn,
    change: work && moduleOn,
    wait: work,
    resolve: work,
    close: desk ? c.status === "RESOLVED" : !closed,
    reopen: moduleOn && !live && (reopenUntil === null || hrChecklistToday() <= reopenUntil),
    rate: !desk && !live,
    draftReply: work && draftReply
  };
}
const NOTHING: HrCaseView["can"] = { reply: false, note: false, assign: false, change: false, wait: false, resolve: false, close: false, reopen: false, rate: false, draftReply: false };

async function viewOf(actor: HrHiringActor, c: HrCaseRecord, side: HrCaseSide, settings: HrHelpdeskSettingsInput, mayAct: boolean): Promise<HrCaseView> {
  const desk = side === "desk";
  const category = hrCaseCategoryOf(settings, c.categoryId);
  const [sealed, events, files, moduleOn, ai, assignable] = await Promise.all([
    prisma.hrCase.findUniqueOrThrow({ where: { id: c.id }, select: { detailsEnc: true, ratingCommentEnc: true } }),
    readCaseEvents(prisma, c.id),
    readCaseFiles(prisma, c.id),
    isHrmsModuleOn("helpdesk"),
    desk && category?.aiAllowed ? hrSupportAiOn() : null,
    desk && mayAct && isLive(c.status) ? assignableTo(prisma, category, c.personId) : []
  ]);
  const timeline = events.filter((e) => desk || !DESK_ONLY.has(e.kind));
  const people = await loadHrOrgPeople(prisma, [c.personId, c.assigneeId, c.raisedById, ...assignable, ...timeline.map((e) => e.byId)]);
  const personOf = (id: string | null) => hrOrgPersonOf(people, id);
  const filesOf = (eventId: string | null): HrCaseFileView[] => files.filter((f) => f.eventId === eventId).map(({ id, name, sizeBytes, mime }) => ({ id, name, sizeBytes, mime }));
  const reopenUntil = reopenUntilOf(c, settings.reopenDays);
  const now = new Date();
  return {
    ...rowOf(c, side, settings, people, now, now),
    unread: false,
    version: c.version,
    details: openHrText("HrCase", c.id, "details", sealed.detailsEnc) ?? "",
    files: filesOf(null),
    raisedBy: c.raisedById === c.personId ? null : personOf(c.raisedById),
    timeline: timeline.map((e) => ({ id: e.id, kind: e.kind, at: e.at.toISOString(), by: personOf(e.byId), text: e.text, from: e.fromText, to: e.toText, files: filesOf(e.id) })),
    reopenUntil,
    rating: c.rating === null ? null : { rating: c.rating, comment: openHrText("HrCase", c.id, "ratingComment", sealed.ratingCommentEnc) ?? "" },
    desk,
    assignees: assignable.map((id) => personOf(id)).filter((p): p is HrOrgPerson => p !== null),
    can: mayAct ? canOf({ c, side, moduleOn, reopenUntil, draftReply: ai?.caseReply === true }) : NOTHING
  };
}

/** Opens a case and marks it read for the caller. */
export async function getHrCase(actor: HrHiringActor, id: string): Promise<HrCaseView> {
  const { row, side, settings } = await loadCaseFor(actor, id, "any");
  await markCaseSeen(prisma, id, actor.id, new Date());
  return viewOf(actor, row, side, settings, true);
}

/** After a change that may have taken the case off the caller's desk: what they changed, once more, with nothing left to do. */
export async function getHrCaseAfterChange(actor: HrHiringActor, id: string): Promise<HrCaseView> {
  try {
    return await getHrCase(actor, id);
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== "HR_CASE_NOT_FOUND") throw error;
    const row = await prisma.hrCase.findUnique({ where: { id } });
    if (!row || row.erasedAt !== null) throw error;
    return viewOf(actor, row, "desk", await getHrHelpdeskSettings(), false);
  }
}
