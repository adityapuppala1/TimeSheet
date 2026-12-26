/** What the organisation services share: the refusals, the people view and the transaction wrapper. */
import type { Prisma } from "@prisma/client";
import type { HrOrgPerson } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation, uniqueIndexNames } from "../../utils/unique-index.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE, isHrChecklistActiveHuman } from "../hr-checklists/checklist-rules.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../workspace-metrics.js";

export interface HrOrgActor {
  id: string;
  /** The role they act as. */
  role?: string;
  ip?: string;
}
export const ipOf = (actor: HrOrgActor) => (actor.ip ? { ipAddress: actor.ip } : undefined);

/** Who a setting may name: an active human, never a system account. */
export const HR_ORG_PERSON_WHERE = { ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE, NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } } } as const;

/* Fixed texts, stable codes; none quotes what was typed. */
export const hrOrgBusy = () => new AppError(409, "Someone else is changing this. Try again.", { code: "HR_REQUEST_BUSY" });
export const hrOrgPersonInvalid = () => new AppError(422, "Choose an active person.", { code: "HR_ORG_PERSON_INVALID" });

/**
 * One write transaction, READ COMMITTED like the other HR writes. A loss to lock contention, or a unique key nobody expected, is
 * 409 HR_REQUEST_BUSY: nothing was written. `onUnique` names the keys this write can meet, by index and column.
 */
export async function hrOrgTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>, onUnique: (names: string[]) => AppError | null = () => null, limits: { maxWait?: number; timeout?: number } = {}): Promise<T> {
  try {
    return await prisma.$transaction(work, { ...HR_TX_OPTIONS, ...limits });
  } catch (error) {
    if (isHrLockContention(error)) throw hrOrgBusy();
    if (isUniqueViolation(error)) throw onUnique(uniqueIndexNames(error)) ?? hrOrgBusy();
    throw error;
  }
}

/** The people these ids name, once each. `active` is false for a deactivated or deleted account. */
export async function loadHrOrgPeople(db: Prisma.TransactionClient, ids: Iterable<string | null>): Promise<Map<string, HrOrgPerson>> {
  const wanted = [...new Set([...ids].filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db.user.findMany({ where: { id: { in: wanted } }, select: { id: true, name: true, avatarUrl: true, status: true, deletedAt: true, isAgent: true } });
  return new Map(rows.map((r) => [r.id, { id: r.id, name: r.name, avatarUrl: r.avatarUrl, active: isHrChecklistActiveHuman(r) }]));
}

/** An id whose account row is gone still shows as someone, so HR sees that the setting needs a new person. */
export function hrOrgPersonOf(people: ReadonlyMap<string, HrOrgPerson>, id: string | null): HrOrgPerson | null {
  if (id === null) return null;
  return people.get(id) ?? { id, name: "Former user", avatarUrl: null, active: false };
}

/** Every id names an active human, or 422 HR_ORG_PERSON_INVALID. */
export async function assertHrOrgPeople(db: Prisma.TransactionClient, ids: readonly string[]): Promise<void> {
  const wanted = [...new Set(ids)];
  const rows = await db.user.findMany({ where: { id: { in: wanted }, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
  // An exact match on purpose: the id column ignores case, and a differently spelt id must not be stored.
  const known = new Set(rows.map((r) => r.id));
  if (!wanted.every((id) => known.has(id))) throw hrOrgPersonInvalid();
}
