/** The workspace's switch for push notifications, and what each person chose. */
import { companyNewsKinds, PUSH_DEFAULT_CHOICES, pushChoicesSchema, pushOutsideHours, pushSettingsSchema, type CompanyNewsKind, type PushChoices, type PushSettingsView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { isUniqueViolation } from "../../utils/unique-index.js";
import { ShortCache } from "../../utils/short-cache.js";
import { audit } from "../audit.service.js";
import { pushKeyProblem, pushKeys } from "./keys.js";

const ID = "global";

/** Asked for every notification that is written. Switched off here counts at once, and on another server within seconds. */
const switches = new ShortCache<boolean>();

/** The server has a key, and the workspace has them on. */
export async function pushIsOn(): Promise<boolean> {
  if (!pushKeys()) return false;
  return switches.get(requireTenantContext().orgId, async () => (await prisma.pushSettings.findUnique({ where: { id: ID }, select: { enabled: true } }))?.enabled === true);
}

const NEWS = { newsOwnDay: true, newsTeamDay: true, newsWishes: true, newsColleague: true, newsHoliday: true, newsClosing: true } as const satisfies Record<CompanyNewsKind, true>;
/** Which of its own notices the workspace wants (services/company-news/). No row: all of them. */
export async function companyNewsSwitches(): Promise<Record<CompanyNewsKind, boolean>> {
  return (await prisma.pushSettings.findUnique({ where: { id: ID }, select: NEWS })) ?? { ...NEWS };
}

export async function getPushSettings(): Promise<PushSettingsView> {
  const [row, news, devices, people] = await Promise.all([
    prisma.pushSettings.findUnique({ where: { id: ID }, select: { enabled: true, decideAllowed: true } }),
    companyNewsSwitches(),
    prisma.pushDevice.count(),
    prisma.pushDevice.findMany({ distinct: ["userId"], select: { userId: true } })
  ]);
  const problem = pushKeyProblem();
  return { enabled: row?.enabled === true, decideAllowed: row?.decideAllowed !== false, news, server: { ready: problem === null, problem }, people: people.length, devices };
}

export async function savePushSettings(actor: { id: string; ip?: string }, body: unknown): Promise<PushSettingsView> {
  const change = pushSettingsSchema.parse(body);
  const { enabled, decideAllowed } = change;
  const problem = pushKeyProblem();
  // Switching off always works.
  if (enabled && problem !== null) throw new AppError(409, problem, { code: "PUSH_NO_KEY" });
  const save = () => prisma.pushSettings.upsert({ where: { id: ID }, create: { id: ID, ...change, updatedById: actor.id }, update: { ...change, updatedById: actor.id }, select: { id: true } });
  // Two at once on a new workspace: the second one finds the row of the first.
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  switches.forget(requireTenantContext().orgId);
  // What is out there can approve nothing any more, also when it is allowed again tomorrow.
  if (enabled === false || decideAllowed === false) await prisma.pushApproval.deleteMany({});
  const note = (action: string) => audit(actor.id, action, "PushSettings", ID, undefined, { ipAddress: actor.ip });
  if (enabled !== undefined) await note(enabled ? "push.switched_on" : "push.switched_off");
  for (const kind of companyNewsKinds) if (change[kind] !== undefined) await note(`company_news.${kind.slice(4).toLowerCase()}_${change[kind] ? "on" : "off"}`);
  if (decideAllowed !== undefined) await note(decideAllowed ? "push.decide_allowed" : "push.decide_forbidden");
  return getPushSettings();
}

const COLUMNS = { userId: true, chat: true, tickets: true, time: true, news: true, other: true, showNames: true, outsideHours: true, decide: true } as const;

export async function pushChoicesOf(userIds: readonly string[]): Promise<Map<string, PushChoices>> {
  const rows = await prisma.pushPersonChoice.findMany({ where: { userId: { in: [...userIds] } }, select: COLUMNS });
  const found = new Map(rows.map(({ userId, outsideHours, ...rest }) => [userId, { ...rest, outsideHours: pushOutsideHours.find((o) => o === outsideHours) ?? "HOLD" }] as const));
  return new Map(userIds.map((id) => [id, found.get(id) ?? { ...PUSH_DEFAULT_CHOICES }]));
}

/** No row: allowed. */
export const mayAnyoneDecide = async (): Promise<boolean> => (await prisma.pushSettings.findUnique({ where: { id: ID }, select: { decideAllowed: true } }))?.decideAllowed !== false;

/** All the switches, read anew: the person's own two (deciding, and news about time and approvals at all), and the workspace's two. */
export async function mayDecideFromPush(userId: string): Promise<boolean> {
  const [settings, own] = await Promise.all([
    prisma.pushSettings.findUnique({ where: { id: ID }, select: { enabled: true, decideAllowed: true } }),
    prisma.pushPersonChoice.findUnique({ where: { userId }, select: { decide: true, time: true } })
  ]);
  return settings?.enabled === true && settings.decideAllowed && own?.decide === true && own.time;
}

/** From now on a button on this person's lock screen can approve things, so both ways are written down. */
async function decideChanged(userId: string, decide: boolean, ip: string | undefined): Promise<void> {
  if (!decide) await prisma.pushApproval.deleteMany({ where: { userId } });
  await audit(userId, decide ? "push.decide_on" : "push.decide_off", "PushPersonChoice", userId, undefined, { ipAddress: ip });
}

export async function changePushChoices(userId: string, body: unknown, ip?: string): Promise<PushChoices> {
  const change = pushChoicesSchema.parse(body);
  if (change.decide && !(await mayAnyoneDecide())) throw new AppError(409, "Deciding from notifications is not allowed in this workspace.", { code: "PUSH_DECIDE_OFF" });
  const save = () => prisma.pushPersonChoice.upsert({ where: { userId }, create: { userId, ...change }, update: change, select: { userId: true } });
  await save().catch((error: unknown) => (isUniqueViolation(error) ? save() : Promise.reject(error)));
  if (change.decide !== undefined) await decideChanged(userId, change.decide, ip);
  return (await pushChoicesOf([userId])).get(userId)!;
}

/** For tests. */
export const forgetPushSwitch = (): void => switches.reset();
