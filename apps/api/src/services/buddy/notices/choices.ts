/** What a person chose about notices and about what others see of them (packages/shared/src/buddy-notices.ts), beside what the workspace allows. */
import { BUDDY_DEFAULT_CHOICES, buddyChoicesSchema, buddyOutsideHoursChoices, type BuddyChoices, type BuddyChoicesView, type BuddyOutsideHours, type BuddySettings } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import type { BuddyCaller } from "../gate.js";
import { doubtPerson } from "../live/hub.js";
import { isAtWork } from "./hours.js";

const COLUMNS = { notices: true, showText: true, outsideHours: true, emailMentions: true, hideReads: true, hideStatus: true } as const;
const outsideHoursOf = (stored: string): BuddyOutsideHours => buddyOutsideHoursChoices.find((choice) => choice === stored) ?? "WORKSPACE";

export async function choicesOf(userId: string): Promise<BuddyChoices> {
  const row = await prisma.buddyPersonChoice.findUnique({ where: { userId }, select: COLUMNS });
  return row ? { ...row, outsideHours: outsideHoursOf(row.outsideHours) } : { ...BUDDY_DEFAULT_CHOICES };
}

/** Nothing is told now: it is outside this person's working hours, and they or the workspace want to be left alone then. */
export async function isQuietFor(userId: string, choice: BuddyOutsideHours, settings: Pick<BuddySettings, "quietHours">, now = new Date()): Promise<boolean> {
  const rule = choice === "WORKSPACE" ? settings.quietHours : choice;
  return rule === "HOLD" && !(await isAtWork(userId, now));
}

export async function viewChoices({ id, settings }: BuddyCaller): Promise<BuddyChoicesView> {
  return { choices: await choicesOf(id), workspace: { showText: settings.showTextInNotifications, outsideHours: settings.quietHours, emailMentions: settings.emailMissedMentions, readReceipts: settings.readReceipts, onlineStatus: settings.onlineStatus } };
}

export async function changeChoices(caller: BuddyCaller, body: unknown): Promise<BuddyChoicesView> {
  const change = buddyChoicesSchema.parse(body);
  await prisma.buddyPersonChoice.upsert({ where: { userId: caller.id }, create: { userId: caller.id, ...change }, update: change, select: { userId: true } });
  // Whoever sees them online now must not for longer than it takes to ask again. Other servers follow with their next check.
  if (change.hideStatus !== undefined) doubtPerson(caller.orgId, caller.id);
  return viewChoices(caller);
}
