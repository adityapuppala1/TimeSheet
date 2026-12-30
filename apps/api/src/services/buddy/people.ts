/** The people named in answers, and which colleagues can be written to or added. */
import type { Prisma } from "@prisma/client";
import { BUDDY_ACCOUNT_TYPE, deniedForRole, rolesOffered, type BuddyPersonView, type RoleName } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { signFileUrl } from "../../utils/file-url.js";
import { getModuleRules, keepWithModule } from "../module-access.service.js";
import { ACTIVE_PERSON_WHERE } from "../people-visibility.service.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../workspace-metrics.js";
import { gathered } from "./shared-read.js";
import type { BuddyDb } from "./tx.js";

export const PERSON_SELECT = { id: true, name: true, avatarUrl: true, designation: true, status: true, deletedAt: true } as const satisfies Prisma.UserSelect;
type PersonRow = Prisma.UserGetPayload<{ select: typeof PERSON_SELECT }>;

/** The picture's address is signed here: Buddy Chat's answers do not pass the general signer (controllers/buddy-chats.controller.ts). */
export const personView = (row: PersonRow, orgId: string): BuddyPersonView => ({
  id: row.id,
  name: row.name,
  avatarUrl: row.avatarUrl === null ? null : signFileUrl(row.avatarUrl, orgId),
  designation: row.designation,
  active: row.status === "ACTIVE" && row.deletedAt === null
});

/** What a person is called does not depend on who asks: one query for the names in all answers of one moment (middleware/in-step.ts). */
const peopleNow = gathered<readonly string[], ReadonlyMap<string, PersonRow>>(100, async (questions) => {
  const rows = await prisma.user.findMany({ where: { id: { in: [...new Set(questions.flat())] } }, select: PERSON_SELECT });
  const found = new Map(rows.map((row) => [row.id, row]));
  return questions.map(() => found);
});

/** Everybody named, once each. An account that is gone keeps its place. */
export async function namePeople(orgId: string, ids: Iterable<string | null | undefined>): Promise<BuddyPersonView[]> {
  const wanted = [...new Set([...ids].filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return [];
  const rows = await peopleNow(orgId, wanted);
  return wanted.map((id) => {
    const row = rows.get(id);
    return row ? personView(row, orgId) : { id, name: "Former user", avatarUrl: null, designation: null, active: false };
  });
}

export const personNotFound = () => new AppError(404, "This person was not found.", { code: "BUDDY_PERSON_NOT_FOUND" });

/** Accounts that may use Buddy Chat, by what is stored about them. The role is asked by keepReachable and mayUseWhere. */
export const REACHABLE_WHERE: Prisma.UserWhereInput = {
  AND: [ACTIVE_PERSON_WHERE, { accountType: BUDDY_ACCOUNT_TYPE }, { NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } } }]
};

/** Of these people, the ones who may use Buddy Chat: active employees with the module in one of their roles. Reads through `prisma`: never inside a transaction. */
export async function keepReachable(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.user.findMany({ where: { AND: [{ id: { in: [...ids] } }, REACHABLE_WHERE] }, select: { id: true } });
  // Compared again by whoever asks: the id column ignores case, and only the stored spelling may go on.
  return new Set(await keepWithModule(rows.map((row) => row.id), "buddy.chat"));
}

/** The same as a filter, for questions inside a transaction: it reads through `prisma`, so ask for it before one. As in keepReachable, one
 *  role that still has the module is enough, and when the choices can't be read nobody counts as refused. The plan is left out: it is
 *  the same for everybody. */
export async function mayUseWhere(module: "buddy.chat" | "buddy.private" = "buddy.chat"): Promise<Prisma.UserWhereInput> {
  const rules = await getModuleRules().catch(() => null);
  const refused = rolesOffered(module).filter((role: RoleName) => deniedForRole(role, rules?.denies).has(module));
  if (refused.length === 0) return REACHABLE_WHERE;
  const allowed = { role: { name: { notIn: refused } } };
  return { AND: [REACHABLE_WHERE, { OR: [allowed, { userRoles: { some: allowed } }] }] };
}

const notReachable = () => new AppError(422, "Choose active colleagues who can use Buddy Chat.", { code: "BUDDY_PERSON_INVALID" });

/** Nobody is added to a group by somebody they blocked. It is said in the same words as for an account that can't be reached: a block is
 *  never told. */
export async function assertNoneBlocked(db: BuddyDb, byId: string, ids: readonly string[]): Promise<void> {
  if ((await db.buddyContact.count({ where: { otherId: byId, state: "BLOCKED", userId: { in: [...ids] } } })) > 0) throw notReachable();
}

/** Those of them who did not block this person, for a list made in one step: `POST /groups` would refuse the whole list for one block. */
export async function withoutBlockers(byId: string, ids: readonly string[]): Promise<Set<string>> {
  const rows = await prisma.buddyContact.findMany({ where: { otherId: byId, state: "BLOCKED", userId: { in: [...ids] } }, select: { userId: true } });
  const blockers = new Set(rows.map((row) => row.userId));
  return new Set(ids.filter((id) => !blockers.has(id)));
}

/** For adding people: all of them or none, so that nobody is left out without a word. */
export async function assertReachable(ids: readonly string[]): Promise<void> {
  const found = await keepReachable(ids);
  if (!ids.every((id) => found.has(id))) throw notReachable();
}
