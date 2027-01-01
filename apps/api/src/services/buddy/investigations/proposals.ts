/**
 * HOW SOMEBODY BECOMES AN APPROVER. A super admin adds people to the list in the settings, and that is only a proposal. They are approvers once a second super admin
 * confirmed them, and count three days after that (people.ts). Until then the list goes on as it was. Taking somebody off works at once and needs nobody.
 *
 * WHY TWO: one administrator can make up two employees, choose them, and be all three. So whoever confirms must be separate from whoever proposed (../../separate-people.ts, which also
 * says what can't be known), and both must have signed in with their password.
 *
 * ONE PROPOSAL AT A TIME. A new one takes the place of the last. What was confirmed is what was shown: the hash stands for all of it.
 *
 * WHILE THE PART IS NOT RELEASED (BUDDY_NOT_READY) the list is saved as any other setting, and nobody on it is an approver.
 */
import type { Prisma } from "@prisma/client";
import { BUDDY_ACCOUNT_TYPE, buddyApproversDecisionSchema, BUDDY_INVESTIGATION_LIMITS, BUDDY_NOT_READY, type BuddyApproversProposal, type BuddySettings } from "@timesheet/shared";
import { createHash } from "node:crypto";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { auditTx } from "../../audit.service.js";
import { separatePeople, type Part, type People } from "../../separate-people.js";
import { HOLDS_SUPER_ADMIN, PERSON } from "../reports/reviewers.js";
import { readBuddyStored } from "../settings.js";
import { confirmedOnly, mailInvestigationNotice, recentChanges, signInChangesOf, superAdminsAnd, wordsFor, writeNotice, type InvestigationNotice } from "./approvers.js";
import { dbNow } from "./log.js";
import { assertByPassword, assertNotWaiting, standingOf, whyTheyCant } from "./people.js";

type Db = Prisma.TransactionClient;
type Actor = { id: string; ip?: string; sessionId?: string };
const OPEN = "open";
const released = () => BUDDY_NOT_READY.investigationsEnabled === undefined;

export const TWO_SUPER_ADMINS =
  "Investigations need two super admins who don't depend on each other: neither made the other's account, made it active again or gave it its role, or set their present password or address, and nobody else did that for both.";
const needTwo = () => new AppError(409, TWO_SUPER_ADMINS, { code: "BUDDY_INVESTIGATION_TWO_ADMINS", details: { setting: "investigationsEnabled" } });

/** Everybody who could propose, or confirm what somebody else proposed. */
const superAdmins = async (db: Db): Promise<string[]> => (await db.user.findMany({ where: { ...PERSON, accountType: BUDDY_ACCOUNT_TYPE, OR: HOLDS_SUPER_ADMIN }, select: { id: true } })).map((u) => u.id);
const mayConfirm = (people: People, proposer: Part, id: string): boolean => people.tie({ choices: [{ proposer, confirmer: { id } }] }) === null;
export async function twoSuperAdmins(db: Db): Promise<boolean> {
  const all = await superAdmins(db);
  const people = await separatePeople(db, all);
  return all.some((one, n) => all.slice(n + 1).some((other) => mayConfirm(people, { id: one }, other)));
}
/** Before investigations are switched on. */
export async function assertTwoSuperAdmins(db: Db, after: BuddySettings): Promise<void> {
  const proposed = await openProposal(db);
  if (new Set([...after.investigationApproverIds, ...(proposed?.ids ?? [])]).size < BUDDY_INVESTIGATION_LIMITS.approvals)
    throw new AppError(422, "Choose at least two people. Two different people approve each request.", { code: "BUDDY_PERSON_INVALID", details: { setting: "investigationApproverIds" } });
  if (!(await twoSuperAdmins(db))) throw needTwo();
}

/** `behind`: everybody whoever proposed it depended on then. Whom they depend on now is asked besides. */
async function openProposal(db: Db) {
  const row = await db.buddyInvestigationProposal.findUnique({ where: { id: OPEN } });
  return row && { ids: JSON.parse(row.peopleIds) as string[], byId: row.byId, behind: row.behind, at: row.at };
}

/* ---------- Saving the settings ---------- */

export interface KeptApprovers {
  /** What is saved: whoever was added is not in it. */
  kept: BuddySettings;
  proposed: boolean;
  /** Writes the notices. They are for mailInvestigationNotice, after the commit. */
  tell: () => Promise<InvestigationNotice[]>;
}
/** Part of saving the settings, whose row is locked. */
export async function keepApprovers(tx: Db, actor: Actor, stored: BuddySettings, after: BuddySettings): Promise<KeptApprovers> {
  if (!released()) return { kept: after, proposed: false, tell: async () => [] };
  await tx.$queryRaw`SELECT userId FROM \`BuddyInvestigationApprover\` ORDER BY userId FOR UPDATE`;
  const before = (await tx.buddyInvestigationApprover.findMany({ select: { userId: true } })).map((a) => a.userId);
  const [gone, added] = [before.filter((id) => !after.investigationApproverIds.includes(id)), after.investigationApproverIds.filter((id) => !before.includes(id))];
  if (gone.length > 0) await tx.buddyInvestigationApprover.deleteMany({ where: { userId: { in: gone } } });
  const last = await openProposal(tx);
  if (added.length > 0) await propose(tx, actor, added);
  const kept = { ...after, investigationApproverIds: after.investigationApproverIds.filter((id) => before.includes(id)) };

  const tell = async (): Promise<InvestigationNotice[]> => {
    if (gone.length === 0 && added.length === 0 && stored.investigationsEnabled === after.investigationsEnabled) return [];
    const everybody = await superAdminsAnd(tx, [...before, ...added, ...(added.length > 0 ? (last?.ids ?? []) : [])]);
    const notices: InvestigationNotice[] = [];
    if (gone.length > 0 || stored.investigationsEnabled !== after.investigationsEnabled) notices.push(await writeNotice(tx, { userIds: everybody, ...wordsFor(gone.length > 0, stored, after), warning: true }));
    if (added.length > 0) {
      const text = `Somebody proposed who may approve investigations in Buddy Chat. They can do so three days after another super admin confirmed it in the settings. If you did not expect this, ask your super admins.`;
      notices.push(await writeNotice(tx, { userIds: everybody, title: "Approvers of investigations were proposed", text: text + (await recentChanges(tx, [actor.id, ...before, ...added])), warning: true }));
    }
    return notices;
  };
  return { kept, proposed: added.length > 0, tell };
}

async function propose(tx: Db, actor: Actor, ids: string[]): Promise<void> {
  await assertByPassword(tx, actor.id, actor.sessionId);
  // As for whoever confirms. Whoever got into an account by a change of these days would otherwise begin it now, and have the confirmation wait for them.
  assertNotWaiting(await standingOf(tx, actor.id));
  const all = await superAdmins(tx);
  const people = await separatePeople(tx, [actor.id, ...all]);
  if (!all.some((other) => mayConfirm(people, { id: actor.id }, other))) throw needTwo();
  const data = { peopleIds: JSON.stringify(ids), byId: actor.id, behind: people.behind(actor.id), at: await dbNow(tx) };
  await tx.buddyInvestigationProposal.upsert({ where: { id: OPEN }, create: { id: OPEN, ...data }, update: data, select: { id: true } });
}

/* ---------- Confirming ---------- */

/** What a super admin reads before they decide. */
export async function viewProposal(db: Db, viewerId: string | undefined): Promise<BuddyApproversProposal | null> {
  const proposal = released() ? await openProposal(db) : null;
  if (!proposal) return null;
  const { ids, byId, behind, at } = proposal;
  const [rows, made, signInChanges, able] = await Promise.all([
    db.user.findMany({ where: { id: { in: ids } }, orderBy: { id: "asc" }, select: { id: true, name: true, email: true, status: true, deletedAt: true, createdAt: true } }),
    db.signInChange.findMany({ where: { ofId: { in: ids }, what: "CREATED" }, select: { ofId: true, byId: true } }),
    signInChangesOf(db, [byId, ...ids]),
    superAdmins(db)
  ]);
  const people = await separatePeople(db, [byId, ...ids, ...able]);
  const proposer: Part = { id: byId, behind };
  const others = await db.user.findMany({ where: { id: { in: [byId, ...made.flatMap((m) => m.byId ?? [])] } }, select: { id: true, name: true } });
  const named = (id: string) => ({ id, name: others.find((u) => u.id === id)?.name ?? "Somebody who has left" });
  const shown = {
    proposedBy: named(byId),
    proposedAt: at.toISOString(),
    people: rows.map((u) => {
      const maker = made.find((m) => m.ofId === u.id)?.byId;
      return { id: u.id, name: u.name, email: u.email, active: u.status === "ACTIVE" && u.deletedAt === null, accountMadeAt: u.createdAt.toISOString(), accountMadeBy: maker ? named(maker) : null, cantDecide: whyTheyCant(people.tie({ choices: [{ approver: { id: u.id }, proposer }] })) };
    }),
    signInChanges
  };
  let whyNot: string | null = null;
  if (viewerId === undefined || !able.includes(viewerId)) whyNot = "Only a super admin with an Employee account can confirm this.";
  else if (viewerId === byId) whyNot = "You proposed it. Another super admin has to confirm it.";
  else if (!mayConfirm(people, proposer, viewerId))
    whyNot = "You can't confirm this: your account, your role, or your present password or address came from whoever proposed it, or they made your account active again, or both of yours came from the same person or from somebody who can't be named. Another super admin has to do it.";
  return { hash: createHash("sha256").update(JSON.stringify(shown)).digest("hex"), ...shown, mayConfirm: whyNot === null, whyNot };
}

const looksDifferent = () => new AppError(409, "This proposal looks different now. Read it again.", { code: "BUDDY_INVESTIGATION_PROPOSAL_CHANGED" });

export async function decideProposal(actor: Actor, body: unknown): Promise<void> {
  const { decision, hash } = buddyApproversDecisionSchema.parse(body);
  const notice = await prisma.$transaction(
    async (tx) => {
      // The same order as saving the settings: the settings, then the approvers.
      await tx.$queryRaw`SELECT id FROM \`BuddyChatSettings\` WHERE id = 'global' FOR UPDATE`;
      await tx.$queryRaw`SELECT userId FROM \`BuddyInvestigationApprover\` ORDER BY userId FOR UPDATE`;
      const [shown, proposal] = [await viewProposal(tx, actor.id), await openProposal(tx)];
      if (!shown || !proposal || shown.hash !== hash) throw looksDifferent();
      const before = (await tx.buddyInvestigationApprover.findMany({ select: { userId: true } })).map((a) => a.userId);
      const confirmed = decision === "CONFIRMED";
      if (confirmed) {
        if (shown.whyNot !== null) throw new AppError(403, shown.whyNot, { code: "BUDDY_INVESTIGATION_NOT_INDEPENDENT" });
        await assertByPassword(tx, actor.id, actor.sessionId);
        assertNotWaiting(await standingOf(tx, actor.id));
        const since = await dbNow(tx);
        const ids = proposal.ids.filter((id) => !before.includes(id));
        const people = await separatePeople(tx, [proposal.byId, actor.id]);
        const chosen = { since, chosenById: proposal.byId, chosenBehind: people.behind(proposal.byId, proposal.behind), confirmedById: actor.id, confirmedBehind: people.behind(actor.id) };
        await tx.buddyInvestigationApprover.createMany({ data: ids.map((userId) => ({ userId, ...chosen })) });
        const { settings } = await readBuddyStored(tx);
        const kept = await confirmedOnly(tx, { ...settings, investigationApproverIds: [...new Set([...settings.investigationApproverIds, ...ids])] });
        await tx.buddyChatSettings.update({ where: { id: "global" }, data: { version: { increment: 1 }, value: kept as unknown as Prisma.InputJsonObject, updatedById: actor.id }, select: { id: true } });
      }
      await tx.buddyInvestigationProposal.delete({ where: { id: OPEN }, select: { id: true } });
      await auditTx(tx, actor.id, confirmed ? "buddy.investigation_approvers_confirmed" : "buddy.investigation_approvers_refused", "BuddyChatSettings", "global", { people: proposal.ids.length }, actor.ip ? { ipAddress: actor.ip } : undefined);
      const what = confirmed ? "confirmed" : "refused";
      const then = confirmed ? "They can approve three days from now" : "Nobody became an approver";
      return writeNotice(tx, {
        userIds: await superAdminsAnd(tx, [...before, ...proposal.ids, proposal.byId]),
        title: `The proposed approvers of investigations were ${what}`,
        text: `A super admin ${what} who was proposed to approve investigations in Buddy Chat. ${then}. If you did not expect this, ask your super admins.${confirmed ? await recentChanges(tx, [...before, ...proposal.ids]) : ""}`,
        warning: true
      });
    },
    { isolationLevel: "ReadCommitted" }
  );
  // Not waited for: see writeSettings (../settings.ts).
  runInBackground(mailInvestigationNotice(notice), "buddy-investigations");
}
