/**
 * Workspaces in which reports may still be open, or requests for an investigation not over, while Buddy Chat is off or not in the plan. The reviewers are told of them as before (dashboard/watch.ts), so this server
 * remembers where that is: when a report comes in, when Buddy Chat is switched off, and once after the start (dashboard/learn.ts). A workspace without an open report is
 * asked once and then left alone.
 */
import { prisma } from "../../../config/prisma.js";
import { areInvestigationsOpen, keepInvestigations } from "../investigations/upkeep.js";
import { tellReviewers } from "./tell.js";

const waiting = new Set<string>();
export const rememberOpenReports = (orgId: string): void => {
  waiting.add(orgId);
};
export const openReportsIn = (): string[] => [...waiting];
export const forgetOpenReports = (orgId: string): void => {
  waiting.delete(orgId);
};

/** Inside the workspace. A request for an investigation counts as well: it still lapses, and the audit log still gets its rows. */
export async function areReportsOpen(): Promise<boolean> {
  return (await prisma.buddyReport.findFirst({ where: { state: "OPEN" }, select: { id: true } })) !== null || (await areInvestigationsOpen());
}
/** Inside the workspace. Tells whoever has to be told, and forgets the workspace when nothing waits there any more. */
export async function tellWhileOff(orgId: string, now: Date): Promise<void> {
  // Before the look: a report that comes in meanwhile is remembered again.
  waiting.delete(orgId);
  if (!(await areReportsOpen())) return;
  waiting.add(orgId);
  await tellReviewers(now);
  await keepInvestigations(now);
}
