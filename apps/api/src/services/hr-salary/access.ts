/**
 * Who may do what with salary. A right comes from its permission hr:salary:* or from being named by a super admin. No role has one of the
 * permissions by itself, hr:pay doesn't include them, and a manager sees nothing. Whoever may not gets the 404 of a page that isn't there.
 */
import { HR_SALARY_NOT_CHECKED, HR_SALARY_PERMISSIONS, HR_SALARY_RIGHT_LABELS, hrSalaryAccessInputSchema, type HrSalaryAccessView, type HrSalaryMyAccess, type HrSalaryRight } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { tellRoleHolders } from "../admin-notices.js";
import { may } from "../hr-approval-requests/views.js";
import { assertHrOrgPeople, HR_ORG_PERSON_WHERE, hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { sendHrNotice } from "../hr-notice.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { assertEmployeeById, isEmployee } from "../people-visibility.service.js";
import { isSalaryApprovedByProfessional, notCheckedText } from "../salary-tax/platform.js";
import { among, idList, salaryAudit, salaryChanged, salaryNotFound, salaryOwn, salaryTransaction, type SalaryActor, type Tx } from "./core.js";

const ROW = "default";
const LISTS = { prepare: "prepareIds", approve: "approveIds", setup: "setupIds", view: "viewIds", proofs: "proofIds", files: "fileIds" } as const satisfies Record<HrSalaryRight, string>;
export interface SalarySettings extends Record<(typeof LISTS)[HrSalaryRight], string[]> {
  version: number;
  keepYears: number | null;
  peopleSeeOwn: boolean;
}

export async function getSalarySettings(db: Tx = prisma): Promise<SalarySettings> {
  const row = await db.hrSalarySettings.findUnique({ where: { id: ROW } });
  return { version: row?.version ?? 0, keepYears: row?.keepYears ?? null, peopleSeeOwn: row?.peopleSeeOwn ?? false, prepareIds: idList(row?.prepareIds), approveIds: idList(row?.approveIds), setupIds: idList(row?.setupIds), viewIds: idList(row?.viewIds), proofIds: idList(row?.proofIds), fileIds: idList(row?.fileIds) };
}
export const hasRight = (actor: Pick<SalaryActor, "id" | "permissions">, settings: SalarySettings, right: HrSalaryRight): boolean => may(actor, HR_SALARY_PERMISSIONS[right]) || among(settings[LISTS[right]], actor.id);

/** One of these rights, or 404. */
export async function requireRight(actor: SalaryActor, ...rights: HrSalaryRight[]): Promise<SalarySettings> {
  const settings = await getSalarySettings();
  if (!rights.some((r) => hasRight(actor, settings, r))) throw salaryNotFound();
  return settings;
}
/** Runs and results are for those who prepare, approve or look at them. Setting up, checking tax proofs and making files don't open a result. */
export const requireReader = (actor: SalaryActor) => requireRight(actor, "prepare", "approve", "view");

export async function getMySalaryAccess(actor: SalaryActor): Promise<HrSalaryMyAccess> {
  if (!(await isHrmsModuleOn("salary").catch(() => false))) return { prepare: false, approve: false, setup: false, view: false, proofs: false, files: false, tax: false, own: false, notChecked: HR_SALARY_NOT_CHECKED };
  const settings = await getSalarySettings();
  const right = (r: HrSalaryRight) => hasRight(actor, settings, r);
  const mine = { prepare: right("prepare"), approve: right("approve"), setup: right("setup"), view: right("view"), proofs: right("proofs"), files: right("files"), tax: await hasTaxPage(actor.id), own: settings.peopleSeeOwn && (await hasOwnResults(actor.id)) };
  // Whoever has nothing to do with salary isn't told more than the notice, and what can't be read counts as not checked.
  const concerned = actor.role === "SUPER_ADMIN" || Object.values(mine).includes(true);
  const approved = concerned && (await isSalaryApprovedByProfessional().catch(() => false));
  return { ...mine, notChecked: notCheckedText(approved) };
}
/** Whatever the switch of "My salary" says: a declaration is the person's own statement, and the page shows no figure of a salary while it is off. */
async function hasTaxPage(userId: string): Promise<boolean> {
  const opened = await prisma.hrSalaryEntry.count({ where: { kind: "POLICY", subject: "TAX_DECLARATIONS", state: "APPROVED", fromMonth: { lte: hrToday().toISOString().slice(0, 7) } } });
  if (opened === 0 && (await prisma.hrSalaryDeclaration.count({ where: { userId, erasedAt: null } })) === 0) return false;
  const person = await prisma.user.findUnique({ where: { id: userId }, select: { accountType: true } });
  return person !== null && isEmployee(person);
}
async function hasOwnResults(userId: string): Promise<boolean> {
  const person = await prisma.user.findUnique({ where: { id: userId }, select: { accountType: true } });
  return person !== null && isEmployee(person) && (await countOwnResults(userId)) > 0;
}
/** One's own results: only while a super admin lets people see them, and only for employees. */
export async function requireOwnResults(actor: SalaryActor): Promise<void> {
  if (!(await getSalarySettings()).peopleSeeOwn) throw salaryNotFound();
  await assertEmployeeById(actor.id);
}
/** Results of this person in an approved run. */
export async function countOwnResults(userId: string): Promise<number> {
  const mine = await prisma.hrSalaryResult.findMany({ where: { userId, state: "OK", erasedAt: null }, select: { calcId: true } });
  return mine.length === 0 ? 0 : prisma.hrSalaryRun.count({ where: { calcId: { in: mine.map((r) => r.calcId) }, state: { in: ["APPROVED", "PAID"] } } });
}

export const superAdminOnly = (actor: SalaryActor) => {
  if (actor.role !== "SUPER_ADMIN") throw salaryNotFound();
};
export async function getSalaryAccess(actor: SalaryActor): Promise<HrSalaryAccessView> {
  superAdminOnly(actor);
  const settings = await getSalarySettings();
  const people = await loadHrOrgPeople(prisma, Object.values(LISTS).flatMap((l) => settings[l]));
  // An outside payroll accountant is a real case, so an External account can be named. The screen says so beside the names.
  const external = new Set((await prisma.user.findMany({ where: { id: { in: [...people.keys()] }, accountType: "EXTERNAL" }, select: { id: true } })).map((p) => p.id));
  return { ...settings, people: [...people.keys()].map((id) => ({ ...hrOrgPersonOf(people, id)!, external: external.has(id) })) };
}

interface AccessChange {
  userId: string;
  given: HrSalaryRight[];
  taken: HrSalaryRight[];
}
export function accessChanges(before: SalarySettings, after: Pick<SalarySettings, (typeof LISTS)[HrSalaryRight]>): AccessChange[] {
  const rights = Object.keys(LISTS) as HrSalaryRight[];
  const people = new Map(Object.values(LISTS).flatMap((l) => [...before[l], ...after[l]]).map((id) => [id.toLowerCase(), id]));
  const only = (id: string, here: typeof after, there: typeof after) => rights.filter((r) => among(here[LISTS[r]], id) && !among(there[LISTS[r]], id));
  return [...people.values()].map((userId) => ({ userId, given: only(userId, after, before), taken: only(userId, before, after) })).filter((c) => c.given.length + c.taken.length > 0);
}
const saidOf = ({ given, taken }: AccessChange): string => {
  const names = (rights: readonly HrSalaryRight[]) => rights.map((r) => HR_SALARY_RIGHT_LABELS[r]).join(", ");
  return [...(given.length > 0 ? [`Given: ${names(given)}.`] : []), ...(taken.length > 0 ? [`Taken away: ${names(taken)}.`] : [])].join(" ");
};
/** Every OTHER super admin and the person learn it, so that nobody opens salary to somebody in silence. */
async function tellAccess(actor: SalaryActor, changes: readonly AccessChange[]): Promise<void> {
  if (changes.length === 0) return;
  const people = new Map((await prisma.user.findMany({ where: { id: { in: [actor.id, ...changes.map((c) => c.userId)] } }, select: { id: true, name: true } })).map((p) => [p.id, p]));
  const lines = changes.map((c) => `${people.get(c.userId)?.name ?? "Former user"}. ${saidOf(c)}`);
  await tellRoleHolders(["SUPER_ADMIN"], actor.id, { title: `${people.get(actor.id)?.name ?? "A super admin"} changed who may work with salary`, body: lines.join(" "), link: "/app/people/salary" });
  for (const c of changes) {
    const person = people.get(c.userId);
    if (person) await sendHrNotice("hr.salary", person, { title: "Your access to salary has changed", body: `${saidOf(c)} If you didn't expect this, tell a super admin.`, link: c.given.length > 0 ? "/app/people/salary" : "/app/people", email: true }).catch((e: unknown) => console.error(`[hr-salary] a notice failed: ${errorCodeOf(e)}`));
  }
}

/** What everybody can open changes with it, so the other super admins learn it too. */
async function tellPeopleSeeOwn(actor: SalaryActor, on: boolean): Promise<void> {
  const name = (await prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } }))?.name ?? "A super admin";
  const body = on ? "On: every employee can open their own approved months under My salary." : "Off: nobody opens their own salary results any more.";
  await tellRoleHolders(["SUPER_ADMIN"], actor.id, { title: `${name} switched "People can see their own results" ${on ? "on" : "off"}`, body, link: "/app/people/salary" });
}

export async function saveSalaryAccess(actor: SalaryActor, body: unknown): Promise<HrSalaryAccessView> {
  superAdminOnly(actor);
  const { version, ...input } = hrSalaryAccessInputSchema.parse(body);
  const { changes, switched } = await salaryTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`HrSalarySettings\` WHERE id = ${ROW} FOR UPDATE`;
    const before = await getSalarySettings(tx);
    if (before.version !== version) throw salaryChanged();
    const lists = Object.values(LISTS);
    if (lists.some((l) => among(input[l], actor.id) && !among(before[l], actor.id))) throw salaryOwn("Nobody can name themselves. Ask another super admin.");
    // Somebody who has left may stay in a list until it is tidied; a new name must be an active person.
    await assertHrOrgPeople(tx, lists.flatMap((l) => input[l].filter((id) => !among(before[l], id))));
    const data = { ...input, updatedById: actor.id };
    if (version === 0) await tx.hrSalarySettings.create({ data: { id: ROW, ...data } });
    else await tx.hrSalarySettings.update({ where: { id: ROW }, data: { ...data, version: { increment: 1 } } });
    await salaryAudit(tx, actor, "access_saved", "HrSalarySettings", ROW, { ...Object.fromEntries(lists.map((l) => [l, input[l]])), keepYears: input.keepYears, peopleSeeOwn: input.peopleSeeOwn });
    return { changes: accessChanges(before, input), switched: before.peopleSeeOwn !== input.peopleSeeOwn };
  });
  runInBackground(tellAccess(actor, changes), "hr-salary notice");
  if (switched) runInBackground(tellPeopleSeeOwn(actor, input.peopleSeeOwn), "hr-salary notice");
  return getSalaryAccess(actor);
}

/** Active people with a right, for a notice. */
export async function peopleWithRight(right: HrSalaryRight): Promise<Array<{ id: string; name: string }>> {
  const settings = await getSalarySettings();
  return prisma.user.findMany({ where: { AND: [HR_ORG_PERSON_WHERE, { OR: [{ id: { in: settings[LISTS[right]] } }, holdsRoleWhere(grants(HR_SALARY_PERMISSIONS[right]))] }] }, select: { id: true, name: true }, take: 100 });
}
/** For a door that is already open: the module has to be on. */
export const salaryRunning = () => new AppError(409, "This month is being worked out now. Wait until it is done.", { code: "HR_SALARY_BUSY" });
