/** What the joining services share (programme phase 5): the refusals, who may act, and the person a joining page is about. */
import type { Prisma } from "@prisma/client";
import { permissions, type HrJoiningSubject } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import type { AuditProvenance } from "../audit.service.js";
import { hasModule } from "../module-access.service.js";
import { ACTIVE_EMPLOYEE_WHERE } from "../people-visibility.service.js";

type Tx = Prisma.TransactionClient;

export const HR_JOINER_ENTITY = "HrPreJoiner";
/** What the joiner does through the link has no actor id. */
export const HR_JOINER_BY: AuditProvenance = { actorType: "SYSTEM", actorLabel: "joiner" };
export const HR_JOINING_BY: AuditProvenance = { actorType: "SYSTEM", actorLabel: "hr-joining" };

/* Fixed texts, stable codes; none quotes what was typed. */
export const hrJoiningNotFound = () => new AppError(404, "Person not found", { code: "HR_PERSON_NOT_FOUND" });
export const hrJoiningInvalid = (message: string) => new AppError(422, message, { code: "HR_JOINING_INVALID" });
export const hrJoiningChanged = () => new AppError(409, "Somebody else changed this. Load the latest, then make your change again.", { code: "HR_JOINING_CHANGED" });
export const hrJoiningNotAccepted = () => new AppError(409, "This is possible only for a joiner who has accepted and has not joined yet.", { code: "HR_JOINING_NOT_ACCEPTED" });
const forbidden = () => new AppError(403, "You can read this, but not change it.", { code: "HR_JOINING_FORBIDDEN" });

export const hrReads = (viewer: HrViewer) => hasModule(viewer, "onboarding.joiners") && may(viewer, permissions.HR_VIEW);
export const hrManages = (viewer: HrViewer) => hrReads(viewer) && may(viewer, permissions.HR_MANAGE);
export function assertHrReads(viewer: HrHiringActor): void {
  if (!hrReads(viewer)) throw hrJoiningNotFound();
}
export function assertHrManages(viewer: HrHiringActor): void {
  assertHrReads(viewer);
  if (!hrManages(viewer)) throw forbidden();
}

/** A joiner, or the employee they became, or an employee who never was one here. */
export interface HrJoiningPerson {
  preJoinerId: string | null;
  userId: string | null;
  name: string;
  designation: string | null;
  department: string | null;
  managerId: string | null;
  siteId: string | null;
  employmentType: string | null;
  joiningDate: Date | null;
  /** An accepted joiner, or an active employee. */
  open: boolean;
}

const PERSON = { designation: true, department: true, managerId: true, siteId: true, employmentType: true } as const;

async function employee(db: Tx, userId: string, preJoinerId: string | null): Promise<HrJoiningPerson | null> {
  const user = await db.user.findFirst({ where: { id: userId, deletedAt: null, isAgent: false }, select: { id: true, name: true, joinDate: true, ...PERSON } });
  if (!user) return null;
  const [active, joiner] = await Promise.all([
    db.user.count({ where: { id: user.id, ...ACTIVE_EMPLOYEE_WHERE } }),
    preJoinerId === null ? db.hrPreJoiner.findUnique({ where: { userId: user.id }, select: { id: true } }) : { id: preJoinerId }
  ]);
  const { joinDate, id, ...rest } = user;
  return { ...rest, userId: id, preJoinerId: joiner?.id ?? null, joiningDate: joinDate, open: active > 0 };
}

/** The 404 of an unknown id. The id of a joiner who has joined names the employee. */
export async function loadHrJoiningPerson(kind: HrJoiningSubject, id: string, db: Tx = prisma): Promise<HrJoiningPerson> {
  if (kind === "people") {
    const found = await employee(db, id, null);
    if (!found) throw hrJoiningNotFound();
    return found;
  }
  const joiner = await db.hrPreJoiner.findUnique({ where: { id }, select: { id: true, name: true, userId: true, status: true, erasedAt: true, plannedJoinDate: true, ...PERSON } });
  if (!joiner || joiner.erasedAt !== null) throw hrJoiningNotFound();
  if (joiner.userId !== null) {
    const found = await employee(db, joiner.userId, joiner.id);
    if (!found) throw hrJoiningNotFound();
    return found;
  }
  const { name, designation, department, managerId, siteId, employmentType } = joiner;
  return { name, designation, department, managerId, siteId, employmentType, userId: null, preJoinerId: joiner.id, joiningDate: joiner.plannedJoinDate, open: joiner.status === "ACCEPTED" };
}

/** The columns that name the owner of a plan, a check or a letter. */
export const hrJoiningOwner = (person: HrJoiningPerson) => (person.userId === null ? { preJoinerId: person.preJoinerId } : { userId: person.userId });
/** For an audit row: ids only. Both keys always, as a rule that hides rows from their own subject drops a row without the key. */
export const hrJoiningSubjectMeta = ({ preJoinerId, userId }: HrJoiningPerson) => ({ preJoinerId, subjectUserId: userId });

/**
 * Locks the person a row belongs to, in the order of plan D3, and reads them again. A joiner who was converted meanwhile comes back as
 * the employee, so a write lands on the row that moved.
 */
export async function lockHrJoiningPerson(tx: Tx, kind: HrJoiningSubject, id: string): Promise<HrJoiningPerson> {
  if (kind === "joiners") await tx.$queryRaw`SELECT id FROM \`HrPreJoiner\` WHERE id = ${id} LOCK IN SHARE MODE`;
  const person = await loadHrJoiningPerson(kind, id, tx);
  if (person.userId !== null) await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${person.userId} LOCK IN SHARE MODE`;
  return person;
}
