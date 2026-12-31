/**
 * WHO MAY DO WHAT with an investigation. This is the only place that answers it, and it is asked again on every request and within every transaction
 * that decides something: whoever loses the role, the account or the choice is out at once.
 *
 *   ask      an active super admin, or an approver who counts
 *   decide   an approver who counted when the request was made, and is separate from the asker, from whoever proposed them and from every other approver whose decision counts. Nobody
 *            who is or ever was in one of its chats, also since. A super admin alone is not enough
 *   read     the asker, while they could still ask
 *   look     at the request and its log, never at a message: the asker, those approvers, and super admins
 *
 * All of them only with an Employee account: never an outside or a system account or an AI teammate, whatever their role.
 *
 * INVOLVED: whoever is named in the request, or was or had been in a chat that fitted it when it was made, also when several groups did
 * (BuddyInvestigationPerson). For them it does not exist, as for a stranger (404). No answer, number or notice may say that something was left out: that would
 * warn the person it is about. Whoever joins a chat LATER keeps what they could see and may stop it, so that nobody can end an investigation or hide its record
 * by adding people to a group. They only can't decide.
 *
 * AN APPROVER COUNTS three full days after a second super admin confirmed them (proposals.ts), and for no request that was made before that: nobody can choose two willing people and ask in the same
 * hour.
 *
 * SOMEBODY ELSE COULD BE ACTING AS THEM. One administrator can reset a password, make up accounts or point the workspace's sign-in or mails at themselves, and then wait as long as
 * they like. Who could is written down (../../sign-in-record.ts), with no limit in time:
 *   - only a sign-in with a password asks, decides or reads (`assertByPassword`): whoever set up single sign-on could always be the one behind it
 *   - whether the asker, whoever proposed and confirmed the approvers, and the approvers are separate is asked of all of them together, in ../../separate-people.ts and nowhere else. It is
 *     asked when somebody asks, proposes, confirms, decides and reads. Two approvals that could come from the same person count as one (decide.ts)
 * And with a limit in time, so that whoever it concerns can notice:
 *   - their own sign-in was changed: an approver's three days begin again, also after an emailed link of their own. The asker never reads for what they had asked
 *     before, unless nobody else could have made the change: then they wait three days
 *   - the workspace's ways to sign in were changed by somebody else: for three days they don't decide or read. Looking and stopping go on, or whoever made the
 *     change could keep everybody from it
 * And whoever approves or asks is always told so themselves (tell.ts).
 */
import { Prisma } from "@prisma/client";
import { BUDDY_ACCOUNT_TYPE, BUDDY_INVESTIGATION_LIMITS } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { AppError } from "../../../middleware/error.js";
import { BUDDY_KEYS_MESSAGE } from "../../../utils/buddy-crypto.js";
import type { Choice, Part, People, Tie } from "../../separate-people.js";
import { isByDeviceKey, isByPassword, signInMarks, workspaceMarks, type SignInMarks } from "../../sign-in-people.js";
import { PERSON, HOLDS_SUPER_ADMIN } from "../reports/reviewers.js";
import { readBuddyStored } from "../settings.js";
import type { KeyHolder } from "../keys.js";
import type { BuddyDb } from "../tx.js";
import { usualWorkspaceKey } from "../workspace-key.js";
import { dbNow } from "./log.js";
import { DAY_MS, INVESTIGATION, type InvestigationRow } from "./scope.js";

export const investigationNotFound = () => new AppError(404, "This request was not found.", { code: "BUDDY_INVESTIGATION_NOT_FOUND" });

/** Who made somebody an approver, and whom those depended on then. */
interface Chosen {
  chosenById: string | null;
  chosenBehind: string;
  confirmedById: string | null;
  confirmedBehind: string;
}
export interface Standing extends SignInMarks {
  id: string;
  superAdmin: boolean;
  approver: (Chosen & { since: Date }) | null;
  /** Until then somebody else could be signed in as them. null: nobody changed anything lately. */
  waitsUntil: Date | null;
}

const WAIT_MS = BUDDY_INVESTIGATION_LIMITS.approverWaitDays * DAY_MS;
export const afterWait = (at: Date): Date => new Date(at.getTime() + WAIT_MS);
/** From when on they are an approver who counts. Only the workspace's changes are not in it: those pass (`waitsUntil`). */
function countsSince({ approver, changedAt }: Standing): Date | null {
  if (approver === null) return null;
  return afterWait(changedAt !== null && changedAt > approver.since ? changedAt : approver.since);
}
/** Did this approver count at that moment? */
export function counted(s: Standing, at: Date): boolean {
  const from = countsSince(s);
  return from !== null && from <= at;
}
/** May they ask, or go on reading what they asked for? */
export const mayAsk = (s: Standing, now: Date): boolean => s.superAdmin || counted(s, now);

interface Asked {
  askedById: string;
  createdAt: Date;
}
type AskedBy = Pick<Asked, "askedById"> & { askedBehind: string };
/** For separatePeople: the asker, who is also the reader, as they were then and are now. */
export const askerOf = (request: AskedBy): Part => ({ id: request.askedById, behind: request.askedBehind });
const chosenBy = (c: Chosen): Pick<Choice, "proposer" | "confirmer"> => ({ proposer: { id: c.chosenById, behind: c.chosenBehind, then: true }, confirmer: { id: c.confirmedById, behind: c.confirmedBehind, then: true } });
/** An approver who decides now, or could. */
export const approverOf = (s: Standing): Choice => ({ approver: { id: s.id }, ...chosenBy(s.approver!) });
type Approval = Chosen & { approverId: string; behind: string };
/** One who has decided. `then`: only what was so at that time counts. */
export const approvalOf = (a: Approval, then?: true): Choice => ({ approver: { id: a.approverId, behind: a.behind, ...(then ? { then } : {}) }, ...chosenBy(a) });
/** Could what is approved still not be the work of one person, now that this asker reads? */
export const stillSeparate = (people: People, request: AskedBy & { approvals: readonly (Approval & { decision: string })[] }): boolean =>
  people.enough(askerOf(request), request.approvals.filter((a) => a.decision === "APPROVED").map((a) => approvalOf(a, true)), BUDDY_INVESTIGATION_LIMITS.approvals);
/** Said to the asker alone: when they read, and with the request. */
export const NOT_SEPARATE = "Since the approval, somebody who may have approved this could have become the one who is signed in as you, or it can't be said for certain who could. Nothing more is shown.";
/** Not any more when somebody else changed their sign-in after they asked, or could have. */
export const isAsker = (s: Standing, request: Asked): boolean => request.askedById === s.id && !(s.takenAt !== null && s.takenAt >= request.createdAt);
/** Whether they are involved is asked besides this. */
export const mayLook = (s: Standing, request: Asked): boolean => isAsker(s, request) || s.superAdmin || counted(s, request.createdAt);
/** Why an approver who counts can't decide about it. null: they can. `people` was asked about both. */
export const tiedTo = (people: People, s: Standing, request: AskedBy): Tie | null => people.tie({ asker: askerOf(request), choices: [approverOf(s)] });
/** Could decide, at the latest after `waitsUntil`. Whether they are in one of its chats is asked besides this (`joinedLater`). */
export const couldDecide = (people: People, s: Standing, request: Asked & AskedBy): boolean => counted(s, request.createdAt) && tiedTo(people, s, request) === null;

const DO_IT_AGAIN = "Ask another super admin, who signed in with their password, to";
const THEN = "Three days later you can decide about new requests.";
const YOU_CANT: Record<Tie, string> = {
  ONESELF: "You could have asked for this yourself, or proposed yourself as an approver. Somebody else has to decide.",
  PASSWORD: `Your password was set by somebody who may have a part in this request, or through a mail they could read. ${DO_IT_AGAIN} reset it. ${THEN}`,
  ADDRESS: `Your email address was changed by somebody who may have a part in this request. ${DO_IT_AGAIN} change it. ${THEN}`,
  AGAIN: `Somebody who may have a part in this request made your account active again, or gave you your role or your account type. ${DO_IT_AGAIN} take that back and do it again. ${THEN}`,
  MADE: "Your account was made by somebody who may have a part in this request, or nobody knows who made it. That can't be changed, so somebody else has to decide.",
  OTHERS: "It can't be said for certain who asked for this, or who chose you as an approver. Somebody else has to decide."
};
/** To an approver, about one request. */
export const whyYouCant = (tie: Tie): string => YOU_CANT[tie];
const THEY_CANT: Record<Tie, string> = {
  ONESELF: "They could have proposed themselves. Another super admin has to propose them.",
  // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- a sentence
  PASSWORD: "Their password was set by whoever proposed them, or by somebody who can't be named. Another super admin has to reset it.",
  ADDRESS: "Their email address was changed by whoever proposed them, or by somebody who can't be named. Another super admin has to change it.",
  AGAIN: "Whoever proposed them, or somebody who can't be named, made their account active again, or gave them their role or their account type. Another super admin has to take that back and do it again.",
  MADE: "Their account was made by whoever proposed them, or nobody knows who made it. Another super admin has to propose them, or choose somebody else.",
  OTHERS: "It can't be said for certain who chose them as an approver. Take them off the list and propose them again."
};
/** About an approver, whatever is asked for. */
export const whyTheyCant = (tie: Tie | null): string | null => tie && THEY_CANT[tie];
const NOT_CERTAIN = "and it can't be said for certain who that could have been. So you can't ask for an investigation.";
const ASKER_CANT: Record<Tie, string> = {
  PASSWORD: `Somebody else set your password, ${NOT_CERTAIN} Set a new one with an emailed link, or ask another super admin to reset it.`,
  ADDRESS: `Somebody else changed your email address, ${NOT_CERTAIN} Ask another super admin to change it.`,
  AGAIN: `Somebody else made your account active again, or gave you your role or your account type, ${NOT_CERTAIN} Ask another super admin to take that back and do it again.`,
  MADE: "It can't be said for certain who made your account, so you can't ask for an investigation. Somebody else has to ask.",
  ONESELF: "",
  OTHERS: ""
};
/** Whoever asks has to be known. */
export function assertKnownAsker(people: People, userId: string): void {
  const tie = people.tie({ asker: { id: userId }, choices: [] });
  if (tie !== null) throw signInAgain(ASKER_CANT[tie]);
}
/** Before a decision, after everything that is said of nobody's sign-in. */
export function assertNotTied(tie: Tie | null): void {
  if (tie !== null) throw signInAgain(whyYouCant(tie));
}

/** The last change of the workspace's ways to sign in within the waiting time, by somebody else than that person. */
export const workspaceChanges = (db: BuddyDb, now: Date): Promise<(userId: string) => Date | null> => workspaceMarks(db, new Date(now.getTime() - WAIT_MS));
/** Whoever set up a sign-in provider could be anybody who comes through it. An unknown way in counts as one. */
export async function assertByPassword(db: BuddyDb, userId: string, sessionId: string | undefined): Promise<void> {
  if (await isByPassword(db, userId, sessionId)) return;
  // The server can't see that a finger or a face opened the key. For this the password itself is asked for.
  if (await isByDeviceKey(db, userId, sessionId)) throw signInAgain("Signing in with fingerprint or face is not enough here. Sign in with your password to go on.");
  throw signInAgain("Single sign-on doesn't count here: whoever set it up could be signed in as you. Sign in with your password to go on.");
}
function signInAgain(message: string): AppError {
  return new AppError(403, message, { code: "BUDDY_INVESTIGATION_SIGN_IN" });
}
export function assertNotWaiting({ waitsUntil }: Standing): void {
  if (waitsUntil !== null) throw signInAgain("Somebody changed how people sign in. For three days after that nobody whom it affects can propose, decide or read here.");
}
/** Everybody with a part in investigations, or only `one` person, who is then there without any part as well. Nobody without an active Employee account. */
export async function readStandings(db: BuddyDb, one?: string): Promise<Map<string, Standing>> {
  const now = await dbNow(db);
  const [{ settings }, chosen, changes] = await Promise.all([readBuddyStored(db), db.buddyInvestigationApprover.findMany(), workspaceChanges(db, now)]);
  // Both must say so: the setting that everybody sees, and the record of since when.
  const approvers = new Map(chosen.filter((a) => settings.investigationApproverIds.includes(a.userId)).map((a) => [a.userId, a]));
  const who: Prisma.UserWhereInput = one === undefined ? { OR: [...HOLDS_SUPER_ADMIN, { id: { in: [...approvers.keys()] } }] } : { id: one };
  const [people, superAdmins] = await Promise.all([
    db.user.findMany({ where: { AND: [{ ...PERSON, accountType: BUDDY_ACCOUNT_TYPE }, who] }, select: { id: true } }),
    db.user.findMany({ where: { AND: [{ ...PERSON, accountType: BUDDY_ACCOUNT_TYPE }, who, { OR: HOLDS_SUPER_ADMIN }] }, select: { id: true } })
  ]);
  const admins = new Set(superAdmins.map((u) => u.id));
  const marks = await signInMarks(db, people.map((u) => u.id));
  return new Map(
    people.map(({ id }) => {
      const { changedAt, takenAt } = marks(id);
      const a = approvers.get(id);
      const waits = [changedAt, changes(id)].flatMap((at) => (at === null ? [] : afterWait(at))).filter((at) => at > now);
      return [id, { id, superAdmin: admins.has(id), changedAt, takenAt, waitsUntil: waits.length === 0 ? null : new Date(Math.max(...waits.map((at) => at.getTime()))), approver: a ?? null }];
    })
  );
}
/** 404 for everybody without an active Employee account. */
export async function standingOf(db: BuddyDb, userId: string): Promise<Standing> {
  const found = (await readStandings(db, userId)).get(userId);
  if (!found) throw investigationNotFound();
  return found;
}

/** Whoever looks at requests. Not a BuddyCaller: the records stay readable when the switch or the plan ended, and a super admin needs no chat. */
export interface Viewer extends KeyHolder {
  standing: Standing;
}
export async function viewerFrom(standing: Standing): Promise<Viewer> {
  const { orgId } = requireTenantContext();
  const workspaceKey = await usualWorkspaceKey(orgId);
  if (!workspaceKey) throw new AppError(503, BUDDY_KEYS_MESSAGE, { code: "BUDDY_SERVER" });
  return { orgId, workspaceKey, standing };
}
export const viewerOf = async (userId: string): Promise<Viewer> => viewerFrom(await standingOf(prisma, userId));

/** One request, for somebody who may look at it. Everybody else gets the answer for a request that does not exist. */
export async function findRequest(db: BuddyDb, standing: Standing, id: string): Promise<InvestigationRow> {
  const row = await db.buddyInvestigation.findUnique({ where: { id }, select: INVESTIGATION });
  // Compared again: the column ignores case.
  if (row?.id !== id || !mayLook(standing, row) || (await isInvolved(db, id, standing.id))) throw investigationNotFound();
  return row;
}
/** The same for changing it. Its chats are locked before it (tx.ts). */
export async function lockRequest(tx: BuddyDb, userId: string, id: string): Promise<{ row: InvestigationRow; standing: Standing }> {
  await tx.$queryRaw`SELECT id FROM \`BuddyInvestigation\` WHERE id = ${id} FOR UPDATE`;
  const standing = await standingOf(tx, userId);
  return { standing, row: await findRequest(tx, standing, id) };
}

/* ---------- Involved ---------- */

/** Inside a query over BuddyInvestigation i: is this person involved in it? */
const involved = (userId: string) => Prisma.sql`EXISTS (SELECT 1 FROM \`BuddyInvestigationPerson\` ip WHERE ip.investigationId = i.id AND ip.userId = ${userId})`;
/** Is or was this person in one of its chats by now? Besides `involved`, for whoever may see it. */
export const joinedLater = (userId: string) => Prisma.sql`EXISTS (SELECT 1 FROM \`BuddyInvestigationChat\` ic JOIN \`BuddyChatMember\` im ON im.chatId = ic.chatId WHERE ic.investigationId = i.id AND im.userId = ${userId})`;

async function isInvolved(db: BuddyDb, investigationId: string, userId: string): Promise<boolean> {
  return (await db.buddyInvestigationPerson.findUnique({ where: { investigationId_userId: { investigationId, userId } }, select: { userId: true } })) !== null;
}
/** Of these requests, those this person can't decide about because they are or were in one of the chats. */
export async function joinedOf(db: BuddyDb, ids: readonly string[], userId: string): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  return new Set((await db.$queryRaw<{ id: string }[]>`SELECT i.id FROM \`BuddyInvestigation\` i WHERE i.id IN (${Prisma.join([...ids])}) AND (${involved(userId)} OR ${joinedLater(userId)})`).map((r) => r.id));
}
/** Everybody who may look at it now and is not involved, for the notices. */
export async function lookers(db: BuddyDb, request: Asked & { id: string }): Promise<Standing[]> {
  const found: Standing[] = [];
  const all = await readStandings(db);
  // The asker may have lost every other part in it.
  const asker = all.get(request.askedById) ?? (await readStandings(db, request.askedById)).get(request.askedById);
  if (asker) all.set(asker.id, asker);
  const left = new Set((await db.buddyInvestigationPerson.findMany({ where: { investigationId: request.id, userId: { in: [...all.keys()] } }, select: { userId: true } })).map((p) => p.userId));
  for (const standing of all.values()) if (mayLook(standing, request) && !left.has(standing.id)) found.push(standing);
  return found;
}

/** Inside a query over BuddyInvestigation i: the requests this person may look at. The same rule as `mayLook`, without those that involve them. */
export function visibleTo(s: Standing): Prisma.Sql {
  const own = s.takenAt === null ? Prisma.sql`i.askedById = ${s.id}` : Prisma.sql`(i.askedById = ${s.id} AND i.createdAt > ${s.takenAt})`;
  const from = countsSince(s);
  const parts = [own, ...(s.superAdmin ? [Prisma.sql`1 = 1`] : []), ...(from ? [Prisma.sql`i.createdAt >= ${from}`] : [])];
  return Prisma.sql`((${Prisma.join(parts, " OR ")}) AND NOT ${involved(s.id)})`;
}
