/**
 * Who sees and works on an HR case (programme phase 7 D6), by relation:
 *   person: whose request it is. Never its desk, whatever their role.
 *   desk:   hr:config; the owner and handlers of its category; its assignee; hr:manage when the category has neither owner nor handlers.
 * hr:view opens nothing. Not allowed to see is the 404 of an unknown id; allowed to see but not to act is 403.
 */
import type { Prisma } from "@prisma/client";
import { permissions, type HrCaseCategory, type HrHelpdeskSettingsInput } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { assertModule, hasModule, keepWithModule } from "../module-access.service.js";
import { getHrHelpdeskSettings } from "./settings.js";

type Tx = Prisma.TransactionClient;
/** As the tenant client returns it: without the sealed text (TENANT_CLIENT_OMIT). */
export type HrCaseRecord = Omit<Prisma.HrCaseGetPayload<object>, "detailsEnc" | "ratingCommentEnc">;

export const caseNotFound = () => new AppError(404, "This case was not found.", { code: "HR_CASE_NOT_FOUND" });
export const caseForbidden = () => new AppError(403, "Forbidden");

const unowned = (c: Pick<HrCaseCategory, "ownerId" | "handlerIds">) => c.ownerId === null && c.handlerIds.length === 0;

/** Whether this person works on the category's cases, their own aside. */
export function worksOnCategory(viewer: HrViewer, c: Pick<HrCaseCategory, "ownerId" | "handlerIds"> | undefined): boolean {
  if (!hasModule(viewer, HR_CASE_MODULE.desk)) return false;
  if (may(viewer, permissions.HR_CONFIG)) return true;
  if (!c) return false;
  return c.ownerId === viewer.id || c.handlerIds.includes(viewer.id) || (unowned(c) && may(viewer, permissions.HR_MANAGE));
}

export type HrCaseSide = "person" | "desk";
/** The switch in "Roles & access" for each side of a case. */
export const HR_CASE_MODULE: Record<HrCaseSide, string> = { person: "helpdesk.ask", desk: "helpdesk.desk" };

export function sideOf(viewer: HrViewer, c: Pick<HrCaseRecord, "personId" | "assigneeId" | "categoryId">, settings: HrHelpdeskSettingsInput): HrCaseSide | null {
  if (c.personId === viewer.id) return "person";
  if (c.assigneeId === viewer.id || worksOnCategory(viewer, settings.categories.find((x) => x.id === c.categoryId))) return "desk";
  return null;
}

/** The cases this person may work on, as a filter. */
export function deskCasesWhere(viewer: HrViewer, settings: HrHelpdeskSettingsInput): Prisma.HrCaseWhereInput {
  if (!hasModule(viewer, HR_CASE_MODULE.desk)) return { id: { in: [] } };
  const scope: Prisma.HrCaseWhereInput = { erasedAt: null, personId: { not: viewer.id } };
  if (may(viewer, permissions.HR_CONFIG)) return scope;
  const categoryId = { in: settings.categories.filter((c) => worksOnCategory(viewer, c)).map((c) => c.id) };
  return { ...scope, OR: [{ categoryId }, { assigneeId: viewer.id }] };
}

/** "HR cases" in the menu: works on a category, or was given a case. */
export async function isOnDesk(viewer: HrViewer, settings: HrHelpdeskSettingsInput): Promise<boolean> {
  if (!hasModule(viewer, HR_CASE_MODULE.desk)) return false;
  return settings.categories.some((c) => worksOnCategory(viewer, c)) || (await prisma.hrCase.count({ where: { assigneeId: viewer.id, erasedAt: null } })) > 0;
}

export async function loadCaseFor(viewer: HrViewer, id: string, need: HrCaseSide | "any", db: Tx = prisma): Promise<{ row: HrCaseRecord; side: HrCaseSide; settings: HrHelpdeskSettingsInput }> {
  const [row, settings] = [await db.hrCase.findUnique({ where: { id } }), await getHrHelpdeskSettings(db)];
  const side = row && row.erasedAt === null ? sideOf(viewer, row, settings) : null;
  if (!row || side === null) throw caseNotFound();
  assertModule(viewer, HR_CASE_MODULE[side]);
  if (need !== "any" && need !== side) throw caseForbidden();
  return { row, side, settings };
}

/** The case locked, and the caller's access checked on what it says now. */
export async function lockCaseFor(tx: Tx, viewer: HrViewer, id: string, need: HrCaseSide | "any") {
  await tx.$queryRaw`SELECT id FROM \`HrCase\` WHERE id = ${id} FOR UPDATE`;
  return loadCaseFor(viewer, id, need, tx);
}

// Without "HR cases" a person could not open a case given to them, so it goes to somebody else ("Roles & access").
const onDeskOnly = (rows: { id: string }[]) => keepWithModule(rows.map((r) => r.id), HR_CASE_MODULE.desk);
const holdersOf = async (db: Tx, key: string) => onDeskOnly(await db.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, holdsRoleWhere(grants(key))] }, select: { id: true } }));
const activeOf = async (db: Tx, ids: readonly (string | null)[]) => onDeskOnly(await db.user.findMany({ where: { id: { in: ids.filter((id): id is string => id !== null) }, ...HR_ORG_PERSON_WHERE }, select: { id: true } }));

/** Active people a case of this category may be given to. Never the person it is about. */
export async function assignableTo(db: Tx, c: HrCaseCategory | undefined, personId: string): Promise<string[]> {
  const named = c ? await activeOf(db, [c.ownerId, ...c.handlerIds]) : [];
  const [config, manage] = [await holdersOf(db, permissions.HR_CONFIG), !c || unowned(c) ? await holdersOf(db, permissions.HR_MANAGE) : []];
  return [...new Set([...named, ...manage, ...config])].filter((id) => id !== personId);
}

/** Who gets a case of this category without being asked: its owner, while active and not the person it is about. */
export async function ownerFor(db: Tx, c: HrCaseCategory | undefined, personId: string): Promise<string | null> {
  if (!c?.ownerId || c.ownerId === personId) return null;
  return (await activeOf(db, [c.ownerId]))[0] ?? null;
}

/** Who hears about a case nobody has: its handlers and owner, else everyone with hr:manage, else hr:config. */
export async function queueAudience(db: Tx, c: HrCaseCategory | undefined, personId: string): Promise<string[]> {
  const others = (ids: readonly string[]) => ids.filter((id) => id !== personId);
  const named = c && !unowned(c) ? others(await activeOf(db, [c.ownerId, ...c.handlerIds])) : others(await holdersOf(db, permissions.HR_MANAGE));
  return named.length > 0 ? named : others(await holdersOf(db, permissions.HR_CONFIG));
}

/** Who is told when a case is late: the person the category names, else everyone with hr:config. */
export async function escalationAudience(db: Tx, c: HrCaseCategory | undefined, personId: string): Promise<string[]> {
  const named = c?.escalateToId && c.escalateToId !== personId ? await activeOf(db, [c.escalateToId]) : [];
  return named.length > 0 ? named : (await holdersOf(db, permissions.HR_CONFIG)).filter((id) => id !== personId);
}
