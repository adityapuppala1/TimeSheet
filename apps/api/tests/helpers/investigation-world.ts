/**
 * Investigations on top of buddy-world.ts. Ana and Ben talk, sup asks, and four more people are approvers since ten days.
 */
import { type BuddyInvestigationInput, type BuddyInvestigationPage, type BuddyInvestigationView, type BuddySettings } from "@timesheet/shared";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { buddyInvestigationLimits } from "../../src/controllers/buddy-investigations.controller.js";
import { hrChecklistToday } from "../../src/services/hr-checklists/run-views.js";
import { clearModuleRulesFor } from "../../src/services/module-access.service.js";
import { backgroundDone } from "./background.js";
import { callAs, ids, ORG, settings, tenant } from "./buddy-world.js";

const DAY = 86_400_000;
/** via, vic, val, vet: approvers. adm: a second super admin. */
const PEOPLE = { via: "EMPLOYEE", vic: "EMPLOYEE", val: "EMPLOYEE", vet: "EMPLOYEE", adm: "SUPER_ADMIN" } as const;
type Extra = keyof typeof PEOPLE;
export const APPROVERS = ["via", "vic", "val", "vet"] as const;
export const extra = {} as Record<Extra, string>;
export type Anyone = Extra | keyof typeof ids;
export const idOf = (who: Anyone): string => (who in extra ? extra[who as Extra] : ids[who as keyof typeof ids]);
let others: string[] = [];

/** After openWorld. Super admins the test database came with are switched off meanwhile. */
export async function openInvestigations(): Promise<void> {
  others = (await tenant.user.findMany({ where: { status: "ACTIVE", id: { not: ids.sup }, OR: [{ role: { name: "SUPER_ADMIN" } }, { userRoles: { some: { role: { name: "SUPER_ADMIN" } } } }] }, select: { id: true } })).map((u) => u.id);
  await tenant.user.updateMany({ where: { id: { in: others } }, data: { status: "INACTIVE" } });
  for (const [who, name] of Object.entries(PEOPLE)) {
    const { id: roleId } = await tenant.role.findFirstOrThrow({ where: { name } });
    extra[who as Extra] = (await tenant.user.create({ data: { name: `${who} Example`, email: `inv-${who}-${ORG}@integration.test`, passwordHash: "x", status: "ACTIVE", accountType: "EMPLOYEE", roleId }, select: { id: true } })).id;
  }
}
export async function closeInvestigations(): Promise<void> {
  await tenant.buddyInvestigation.deleteMany({});
  await tenant.buddyInvestigationApprover.deleteMany({});
  await tenant.buddyInvestigationProposal.deleteMany({});
  await tenant.signInChange.deleteMany({});
  await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "buddy.investigation_" } } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(extra) } } });
  await tenant.user.updateMany({ where: { id: { in: others } }, data: { status: "ACTIVE" } });
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyInvestigationsEnabled: false } });
}
export async function investigationsInPlan(on: boolean): Promise<void> {
  await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyInvestigationsEnabled: on } });
  clearModuleRulesFor(ORG);
}
export const inSettings = (over: Partial<BuddySettings> = {}) => settings({ investigationsEnabled: true, investigationApproverIds: APPROVERS.map(idOf), filesEnabled: true, ...over });
/** Everybody is signed in with their password: nothing else asks, decides or reads. */
export const passwordSession = (userId: string) => `password-${userId}`;
/** The record begins now: everybody who is there already is from before it. */
export async function beginRecord(): Promise<void> {
  await tenant.signInChange.deleteMany({});
  const begunAt = new Date();
  await tenant.signInRecord.upsert({ where: { id: "global" }, create: { id: "global", begunAt }, update: { begunAt } });
}
/** After freshChats. */
export async function freshInvestigations(): Promise<void> {
  await tenant.session.deleteMany({ where: { id: { startsWith: "password-" } } });
  await tenant.session.createMany({ data: [...Object.values(extra), ...Object.values(ids)].map((userId) => ({ id: passwordSession(userId), userId, refreshHash: "x", expiresAt: new Date(Date.now() + 365 * DAY), authMethod: "PASSWORD" })) });
  await investigationsInPlan(true);
  await tenant.user.updateMany({ where: { id: { in: [...Object.values(extra), ...Object.values(ids)] } }, data: { status: "ACTIVE", accountType: "EMPLOYEE", signInResetByOtherAt: null } });
  await beginRecord();
  await tenant.buddyInvestigationProposal.deleteMany({});
  await tenant.buddyInvestigationApprover.createMany({ data: APPROVERS.map((who) => ({ userId: extra[who], since: new Date(Date.now() - 10 * DAY), chosenById: ids.sup, chosenBehind: "[]", confirmedById: extra.adm, confirmedBehind: "[]" })) });
  await inSettings();
  for (const id of Object.values(extra)) {
    buddyInvestigationLimits.look.resetKey(`buddy-investigation:${ORG}:${id}`);
    buddyInvestigationLimits.open.resetKey(`buddy-investigation-open:${ORG}:${id}`);
    buddyInvestigationLimits.people.resetKey(`buddy-investigation-people:${ORG}:${id}`);
  }
  await settled();
  await tenant.notification.deleteMany({ where: { category: "buddy.investigation" } });
  await tenant.auditLog.deleteMany({ where: { action: { startsWith: "buddy.investigation_" } } });
}
/** As if `by` had changed how this person signs in: null for somebody nobody knows. */
export async function signInOf(who: Anyone, by: Anyone | null, { at = new Date(), what = "PASSWORD", behind = [] }: { at?: Date; what?: string; behind?: readonly string[] } = {}): Promise<void> {
  await tenant.signInChange.create({ data: { what, byId: by && idOf(by), behind: JSON.stringify(behind), ofId: idOf(who), at }, select: { id: true } });
}
/** What goes on in the background is written by now. For certain where the test file has the mock of ./background.ts, however slow the machine is. */
export async function settled(): Promise<void> {
  await new Promise((r) => setTimeout(r, 150));
  await backgroundDone();
}

type Verb = "get" | "post";
export const callBy = (who: Anyone, method: Verb, path = "", body?: object) => callAs(idOf(who), method, `/investigations${path}`, body, ORG, passwordSession(idOf(who)));
export const dayBefore = (n: number): string => hrChecklistToday(new Date(Date.now() - n * DAY));
export const between = (a: Anyone, b: Anyone) => ({ kind: "DIRECT" as const, personIds: [idOf(a), idOf(b)] });
export const theGroup = (name: string, who: Anyone) => ({ kind: "GROUP" as const, name, personId: idOf(who) });
export const wanted = (over: Partial<BuddyInvestigationInput> = {}): BuddyInvestigationInput => ({ title: "Case 7", reason: "A complaint came in about this conversation.", chats: [between("ana", "ben")], from: dayBefore(5), to: dayBefore(0), days: 14, ...over });
export const ask = async (over: Partial<BuddyInvestigationInput> = {}, who: Anyone = "sup"): Promise<string> => (await callBy(who, "post", "", wanted(over)).expect(201)).body.id;
export const see = async (who: Anyone, id: string): Promise<BuddyInvestigationView> => (await callBy(who, "get", `/${id}`).expect(200)).body;
export const row = (id: string) => tenant.buddyInvestigation.findUniqueOrThrow({ where: { id } });
export const decision = async (who: Anyone, id: string, over: object = {}) => callBy(who, "post", `/${id}/approval`, { decision: "APPROVED", scopeHash: (await row(id)).scopeHash, ...over });
export async function approved(over: Partial<BuddyInvestigationInput> = {}, who: Anyone = "sup"): Promise<string> {
  const id = await ask(over, who);
  for (const by of ["via", "vic"] as const) expectOk(await decision(by, id));
  return id;
}
function expectOk(res: { status: number; body: unknown }): void {
  if (res.status !== 200) throw new Error(`${res.status} ${JSON.stringify(res.body)}`);
}
export const read = (who: Anyone, id: string, position = 1, body: object = {}) => callBy(who, "post", `/${id}/chats/${position}/messages`, body);
export const page = async (id: string, position = 1, body: object = {}, who: Anyone = "sup"): Promise<BuddyInvestigationPage> => (await read(who, id, position, body).expect(200)).body;
export const logOf = async (id: string): Promise<string[]> => (await tenant.buddyInvestigationEvent.findMany({ where: { investigationId: id }, orderBy: { no: "asc" } })).map((e) => e.what);
/** Times of this chat's messages, oldest first. */
export async function writtenAt(chatId: number, times: Date[]): Promise<void> {
  const rows = await tenant.buddyMessage.findMany({ where: { chatId }, orderBy: { seq: "asc" }, select: { seq: true } });
  for (const [n, { seq }] of rows.entries()) if (times[n]) await tenant.buddyMessage.update({ where: { chatId_seq: { chatId, seq } }, data: { sentAt: times[n] } });
}
/** What somebody was told. Where background.ts is mocked the mails have gone by then too, so a test may count them next. */
export async function notices(who: Anyone) {
  await backgroundDone();
  return tenant.notification.findMany({ where: { userId: idOf(who), category: "buddy.investigation" }, orderBy: { createdAt: "asc" }, select: { title: true, body: true, link: true } });
}
