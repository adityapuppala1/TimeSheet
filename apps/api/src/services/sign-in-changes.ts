/**
 * What happens when the ways of signing in change (sign-in-people.ts keeps who made the change): for the whole workspace, or for one approver. The people with a part
 * in investigations are told. Approving and reading waits three days after it (buddy/investigations/people.ts); nobody's ordinary sign-in changes.
 *
 * A change for the workspace is written together with the notices, in the transaction that makes it (`change`). What is kept in the control database can't be in that: there it is
 * WRITTEN BEFORE IT IS MADE, and if it can't be, the change is not made.
 */
import type { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { errorCodeOf } from "../utils/error-code.js";
import { runInBackground } from "../utils/run-in-background.js";
import { mailInvestigationNotice, tellSignInChanged } from "./buddy/investigations/approvers.js";
import { ACTOR_TX, lockActor, noteSignIn, orBusy, type By, type WorkspaceChange } from "./sign-in-people.js";

export { SIGN_IN_MAILS } from "./sign-in-people.js";
const TELL_AGAIN_MS = 3_600_000;

interface Workspace<T> {
  /** A provider that was not set up before, so nobody else had a hand in it. */
  fresh?: boolean;
  change?: (tx: Prisma.TransactionClient) => Promise<T>;
}
async function note<T>(whoIn: (tx: Prisma.TransactionClient) => Promise<By>, what: WorkspaceChange, { fresh = false, change }: Workspace<T>): Promise<T> {
  const { told, made } = await prisma.$transaction(async (tx) => {
    const by = await whoIn(tx);
    const before = await tx.signInChange.findFirst({ where: { byId: by.id, what, ofId: null, at: { gt: new Date(Date.now() - TELL_AGAIN_MS) } }, select: { id: true } });
    await noteSignIn(tx, by, what, { fresh });
    return { told: before ? null : await tellSignInChanged(tx, null), made: (await change?.(tx)) as T };
  }, ACTOR_TX).catch(orBusy("Somebody else is changing how people sign in right now. Try again."));
  if (told) runInBackground(mailInvestigationNotice(told), "sign-in-changes");
  return made;
}
export const noteWorkspaceSignIn = <T = void>(by: By, what: WorkspaceChange, options: Workspace<T> = {}): Promise<T> => note(async () => by, what, options);
/** By whoever this request comes from: refused when they were signed out meanwhile. */
export const noteSignInChange = <T = void>(req: { user?: { id: string; role: string }; sessionId?: string }, what: WorkspaceChange, options: Workspace<T> = {}): Promise<T> =>
  note(async (tx) => (await lockActor(tx, { id: req.user!.id, role: req.user!.role, sessionId: req.sessionId }))(), what, options);

/** After a change of how this person signs in was written down. Only about an approver, and it never fails the change. */
export async function tellSignInChangedFor(targetId: string): Promise<void> {
  try {
    // By the id as it is stored: the column ignores case.
    const approver = await prisma.buddyInvestigationApprover.findUnique({ where: { userId: targetId }, select: { userId: true } });
    if (!approver) return;
    const told = await prisma.$transaction((tx) => tellSignInChanged(tx, approver.userId));
    if (told) runInBackground(mailInvestigationNotice(told), "sign-in-changes");
  } catch (error) {
    console.error(`[sign-in-changes] nobody could be told: ${errorCodeOf(error)}`);
  }
}
