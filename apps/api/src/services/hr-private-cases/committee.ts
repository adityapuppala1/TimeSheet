/**
 * The committee that reads private reports, and its settings (programme phase 7 D17, D18, D19). A super admin appoints; the members are
 * known to everyone. Nothing here says whether a report exists: not an answer, not a refusal, not an audit row.
 *
 * LOCKS: every change takes the settings row FOR UPDATE, and a report being sent or handed on holds it in share mode, so a report
 * never goes to somebody who is being removed. The row comes before any report.
 */
import { isDeepStrictEqual } from "node:util";
import type { Prisma } from "@prisma/client";
import {
  canChangeHrSettings,
  HR_COMMITTEE_MIN_MEMBERS,
  HR_DEFAULT_PRIVATE_SETTINGS,
  hrCommitteeAddSchema,
  hrCommitteeUpdateSchema,
  hrPrivateCaseKinds,
  hrPrivateSettingsInputSchema,
  permissions,
  type HrCommitteeChange,
  type HrCommitteeMember,
  type HrCommitteeRole,
  type HrCommitteeSettingsView,
  type HrPrivateCaseKind,
  type HrPrivateSettingsInput
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrKeyRingConfigured } from "../../utils/hr-crypto.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may } from "../hr-approval-requests/views.js";
import { HR_ORG_PERSON_WHERE, hrOrgPersonOf, hrOrgTransaction, ipOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { tellHrHelpUpdate } from "../hr-support/notices.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { openKinds, type CommitteePerson } from "./private-rules.js";
import { endReader, privateForbidden, privatePersonInvalid, type Tx } from "./records.js";

const SETTINGS_ID = "default";
const CHANGES_SHOWN = 50;

const memberNotFound = () => new AppError(404, "This member was not found.", { code: "HR_COMMITTEE_NOT_FOUND" });
const settingsChanged = () => new AppError(409, "Somebody else changed these settings. Load the latest, then make your change again.", { code: "HR_PRIVATE_SETTINGS_CHANGED" });
const tooSmall = () => new AppError(409, `Keep at least ${HR_COMMITTEE_MIN_MEMBERS} members for each kind of report. Add the new member first.`, { code: "HR_COMMITTEE_TOO_SMALL" });
const notOneself = () => new AppError(403, "Another super admin has to do this for you.", { code: "HR_COMMITTEE_SELF" });
const alreadyMember = () => new AppError(409, "This person is on the committee already. Change what they handle instead.", { code: "HR_COMMITTEE_EXISTS" });

/* ---------- Reading ---------- */

type MemberRow = Prisma.HrCommitteeMemberGetPayload<object>;
const kindsOf = (value: unknown): HrPrivateCaseKind[] => (Array.isArray(value) ? hrPrivateCaseKinds.filter((k) => value.includes(k)) : []);
const isLive = { removedAt: null } as const;

export async function getPrivateSettings(db: Tx = prisma): Promise<HrPrivateSettingsInput> {
  const row = await db.hrPrivateSettings.findUnique({ where: { id: SETTINGS_ID } });
  if (!row) return HR_DEFAULT_PRIVATE_SETTINGS;
  const { version, remindBeforeDays, keepYears, outsideHelp } = row;
  return { version, poshDays: row.poshDays as HrPrivateSettingsInput["poshDays"], remindBeforeDays, keepYears, outsideHelp };
}

/** The members with an account, and whether each of them may read anything now. */
export async function loadCommittee(db: Tx): Promise<CommitteePerson[]> {
  const rows = await db.hrCommitteeMember.findMany({ where: { ...isLive, personId: { not: null } }, orderBy: [{ since: "asc" }, { id: "asc" }] });
  if (rows.length === 0) return [];
  const people = await db.user.findMany({ where: { id: { in: rows.flatMap((r) => r.personId ?? []) }, ...HR_ORG_PERSON_WHERE }, select: { id: true, signInResetByOtherAt: true } });
  return rows.map((r) => {
    const person = people.find((p) => p.id === r.personId);
    return { memberId: r.id, personId: r.personId!, kinds: kindsOf(r.kinds), active: person !== undefined, locked: person?.signInResetByOtherAt != null };
  });
}

/** Whether somebody else reset this account's sign-in (D18). */
export async function isSignInLocked(db: Tx, personId: string): Promise<boolean> {
  return (await db.user.findUnique({ where: { id: personId }, select: { signInResetByOtherAt: true } }))?.signInResetByOtherAt != null;
}

const isMember = async (personId: string) => (await prisma.hrCommitteeMember.count({ where: { ...isLive, personId } })) > 0;

function memberView(row: MemberRow, people: Awaited<ReturnType<typeof loadHrOrgPeople>>): HrCommitteeMember {
  const person = hrOrgPersonOf(people, row.personId);
  return { id: row.id, person, name: person?.name ?? row.externalName ?? "", role: row.role as HrCommitteeRole, kinds: kindsOf(row.kinds), since: row.since.toISOString() };
}

/** For HR help: who is on the committee, and which kinds can be reported. */
export async function getCommittee(): Promise<{ members: HrCommitteeMember[]; open: HrPrivateCaseKind[] }> {
  const [rows, committee] = await Promise.all([prisma.hrCommitteeMember.findMany({ where: isLive, orderBy: [{ since: "asc" }, { id: "asc" }] }), loadCommittee(prisma)]);
  const people = await loadHrOrgPeople(prisma, rows.map((r) => r.personId));
  return { members: rows.map((r) => memberView(r, people)), open: openKinds(committee) };
}

/** What the HR help page needs of it, for one person. */
export async function getPrivateAccess(personId: string): Promise<{ kinds: HrPrivateCaseKind[]; member: boolean }> {
  const committee = await loadCommittee(prisma);
  return { kinds: hrKeyRingConfigured() ? openKinds(committee) : [], member: committee.some((m) => m.active && m.personId === personId) };
}

export async function getCommitteeSettings(actor: HrHiringActor): Promise<HrCommitteeSettingsView> {
  if (!may(actor, permissions.HR_CONFIG) && !(await isMember(actor.id))) throw privateForbidden();
  const [settings, committee, changes] = await Promise.all([getPrivateSettings(), getCommittee(), prisma.hrCommitteeChange.findMany({ orderBy: [{ at: "desc" }, { id: "desc" }], take: CHANGES_SHOWN })]);
  const people = await loadHrOrgPeople(prisma, changes.map((c) => c.byId));
  return {
    settings,
    ...committee,
    changes: changes.map((c) => ({ id: c.id, at: c.at.toISOString(), by: hrOrgPersonOf(people, c.byId), what: c.what as HrCommitteeChange["what"], name: c.name })),
    keysReady: hrKeyRingConfigured(),
    canEdit: canChangeHrSettings(actor)
  };
}

/* ---------- Changing ---------- */

/** Holds the committee as it is until the transaction ends. */
export async function shareCommitteeTx(tx: Tx): Promise<CommitteePerson[]> {
  await tx.$queryRaw`SELECT id FROM \`HrPrivateSettings\` WHERE id = ${SETTINGS_ID} LOCK IN SHARE MODE`;
  return loadCommittee(tx);
}

/** One change at a time. The row is made on first use, with the defaults. */
async function lockCommitteeTx(tx: Tx, actorId: string): Promise<void> {
  const { version, poshDays, remindBeforeDays, keepYears, outsideHelp } = HR_DEFAULT_PRIVATE_SETTINGS;
  await tx.$executeRaw`INSERT IGNORE INTO \`HrPrivateSettings\` (id, version, poshDays, remindBeforeDays, keepYears, outsideHelp, updatedById, updatedAt)
    VALUES (${SETTINGS_ID}, ${version}, ${JSON.stringify(poshDays)}, ${remindBeforeDays}, ${keepYears}, ${outsideHelp}, ${actorId}, CURRENT_TIMESTAMP(3))`;
  await tx.$queryRaw`SELECT id FROM \`HrPrivateSettings\` WHERE id = ${SETTINGS_ID} FOR UPDATE`;
}

/** Kinds whose first members have been set, now or earlier: from then on nobody can put themselves in. */
async function setUpKinds(tx: Tx): Promise<Set<HrPrivateCaseKind>> {
  const rows = await tx.hrCommitteeMember.findMany({ where: { personId: { not: null } }, select: { personId: true, everKinds: true } });
  return new Set(hrPrivateCaseKinds.filter((kind) => new Set(rows.filter((r) => kindsOf(r.everKinds).includes(kind)).map((r) => r.personId)).size >= HR_COMMITTEE_MIN_MEMBERS));
}

/** Refuses a change that would leave a set-up kind with fewer than two active members because of who goes. */
async function assertEnoughLeft(tx: Tx, memberId: string, lost: readonly HrPrivateCaseKind[]): Promise<void> {
  const committee = await loadCommittee(tx);
  if (!committee.some((m) => m.memberId === memberId && m.active)) return;
  const setUp = await setUpKinds(tx);
  const left = (kind: HrPrivateCaseKind) => committee.filter((m) => m.active && m.memberId !== memberId && m.kinds.includes(kind)).length;
  if (lost.some((kind) => setUp.has(kind) && left(kind) < HR_COMMITTEE_MIN_MEMBERS)) throw tooSmall();
}

interface Changed {
  what: HrCommitteeChange["what"];
  name: string | null;
  memberId?: string;
  personId?: string | null;
  /** Field names or kinds only. */
  changed?: readonly string[];
}

/** One change: locked, listed, audited, and told to everyone who was or is a member. */
async function changeCommittee(actor: HrHiringActor, work: (tx: Tx) => Promise<Changed | null>, onUnique?: () => AppError): Promise<HrCommitteeSettingsView> {
  const told = await hrOrgTransaction(
    async (tx) => {
      await lockCommitteeTx(tx, actor.id);
      const before = await tx.hrCommitteeMember.findMany({ where: isLive, select: { personId: true } });
      const change = await work(tx);
      if (change === null) return [];
      await tx.hrCommitteeChange.create({ data: { byId: actor.id, what: change.what, name: change.name }, select: { id: true } });
      const { what, memberId, personId, changed } = change;
      await auditTx(tx, actor.id, "hr.committee_changed", "HrCommitteeMember", memberId ?? SETTINGS_ID, { what, ...(personId ? { subjectUserId: personId } : {}), ...(changed ? { changed: [...changed] } : {}) }, ipOf(actor));
      return [...before.map((m) => m.personId), personId ?? null];
    },
    onUnique && (() => onUnique())
  );
  tellHrHelpUpdate(told.filter((id) => id !== actor.id));
  return getCommitteeSettings(actor);
}

async function memberFor(tx: Tx, memberId: string): Promise<MemberRow> {
  const member = await tx.hrCommitteeMember.findUnique({ where: { id: memberId } });
  if (member?.removedAt !== null) throw memberNotFound();
  return member;
}

const nameOf = async (tx: Tx, member: Pick<MemberRow, "personId" | "externalName">) =>
  member.personId === null ? member.externalName : ((await loadHrOrgPeople(tx, [member.personId])).get(member.personId)?.name ?? "Former user");

/** Changing members stays possible while the module is off: reports that exist still need somebody to read them. */
export async function addCommitteeMember(actor: HrHiringActor, body: unknown): Promise<HrCommitteeSettingsView> {
  const { personId, externalName, role, kinds } = hrCommitteeAddSchema.parse(body);
  return changeCommittee(
    actor,
    async (tx) => {
      if (personId !== null) {
        // An exact match: the id column ignores case, and access compares ids exactly.
        const person = await tx.user.findFirst({ where: { id: personId, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
        if (person?.id !== personId) throw privatePersonInvalid();
        const setUp = await setUpKinds(tx);
        if (personId === actor.id && kinds.some((k) => setUp.has(k))) throw notOneself();
        if ((await tx.hrCommitteeMember.count({ where: { liveKey: personId } })) > 0) throw alreadyMember();
      }
      const name = personId === null ? externalName : null;
      const member = await tx.hrCommitteeMember.create({ data: { personId, externalName: name, role, kinds, everKinds: kinds, liveKey: personId } });
      return { what: "ADDED", name: await nameOf(tx, member), memberId: member.id, personId, changed: kinds };
    },
    alreadyMember
  );
}

export async function updateCommitteeMember(actor: HrHiringActor, memberId: string, body: unknown): Promise<HrCommitteeSettingsView> {
  const input = hrCommitteeUpdateSchema.parse(body);
  return changeCommittee(actor, async (tx) => {
    const member = await memberFor(tx, memberId);
    if (member.personId === null && input.role !== "EXTERNAL") throw privatePersonInvalid("Someone without an account can only be an external member.");
    const had = kindsOf(member.kinds);
    const gained = input.kinds.filter((k) => !had.includes(k));
    const lost = had.filter((k) => !input.kinds.includes(k));
    if (gained.length === 0 && lost.length === 0 && input.role === member.role) return null;
    if (member.personId === actor.id && gained.length > 0) {
      const setUp = await setUpKinds(tx);
      if (gained.some((k) => setUp.has(k))) throw notOneself();
    }
    await assertEnoughLeft(tx, member.id, lost);
    const ever = kindsOf(member.everKinds);
    await tx.hrCommitteeMember.update({ where: { id: member.id }, data: { role: input.role, kinds: input.kinds, everKinds: [...ever, ...input.kinds.filter((k) => !ever.includes(k))] }, select: { id: true } });
    return { what: "CHANGED", name: await nameOf(tx, member), memberId: member.id, personId: member.personId, changed: [...(input.role === member.role ? [] : ["role"]), ...(gained.length + lost.length > 0 ? ["kinds"] : [])] };
  });
}

/** Ends everything the member could read, in the same transaction. */
export async function removeCommitteeMember(actor: HrHiringActor, memberId: string): Promise<HrCommitteeSettingsView> {
  return changeCommittee(actor, async (tx) => {
    const member = await memberFor(tx, memberId);
    await assertEnoughLeft(tx, member.id, kindsOf(member.kinds));
    const now = new Date();
    await tx.hrCommitteeMember.update({ where: { id: member.id }, data: { removedAt: now, liveKey: null }, select: { id: true } });
    // Without keys nothing was ever sealed for them, and nothing can be read.
    if (member.personId !== null && hrKeyRingConfigured()) await endReader(tx, member.personId, now);
    return { what: "REMOVED", name: await nameOf(tx, member), memberId: member.id, personId: member.personId };
  });
}

const SETTING_KEYS = ["poshDays", "remindBeforeDays", "keepYears", "outsideHelp"] as const;

export async function savePrivateSettings(actor: HrHiringActor, body: unknown): Promise<HrCommitteeSettingsView> {
  const input = hrPrivateSettingsInputSchema.parse(body);
  await assertHrmsModuleEnabled("helpdesk");
  return changeCommittee(actor, async (tx) => {
    const current = await getPrivateSettings(tx);
    if (current.version !== input.version) throw settingsChanged();
    const changed = SETTING_KEYS.filter((k) => !isDeepStrictEqual(input[k], current[k]));
    if (changed.length === 0) return null;
    await tx.hrPrivateSettings.update({ where: { id: SETTINGS_ID }, data: { ...input, version: current.version + 1, updatedById: actor.id }, select: { id: true } });
    return { what: "SETTINGS", name: null, changed };
  });
}
