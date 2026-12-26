/** The numbers on the Onboarding page (programme phase 5): plain rules on the workspace's days and months. hr:view. */
import { hrChecklistOwnerRoles, hrPreJoinerWithdrawReasons, type HrJoiningNumbers } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { getHrJoiningSettings } from "./settings.js";
import { assertHrReads } from "./shared.js";
import { hrJoinerDocuments, hrRulesOfJoiner } from "./state.js";

const DAY_MS = 86_400_000;
const DROP_OUT_DAYS = 90;

async function monthNumbers(today: Date) {
  const plannedJoinDate = { gte: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)), lt: new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1)) };
  const [joiningThisMonth, joinedThisMonth] = await Promise.all([
    prisma.hrPreJoiner.count({ where: { plannedJoinDate, status: { in: ["ACCEPTED", "JOINED"] } } }),
    prisma.hrPreJoiner.count({ where: { plannedJoinDate, status: "JOINED" } })
  ]);
  return { joiningThisMonth, joinedThisMonth };
}

const openRunTasks = async () => {
  const runs = await prisma.hrChecklistRun.findMany({ where: { kind: "ONBOARDING", status: "OPEN" }, select: { id: true } });
  return { runId: { in: runs.map((r) => r.id) } };
};
const overdueWhere = (today: Date) => ({ status: { in: ["TODO" as const, "BLOCKED" as const] }, dueDate: { lt: today } });
/** The overdue joining tasks (openRunTasks and overdueWhere, joined in one read), for the counts and reminders of programme phase 9. */
export const overdueHrJoiningTasks = (today: Date) => prisma.$queryRaw<Array<{ assigneeId: string | null; dueDate: Date }>>`
  SELECT t.assigneeId, t.dueDate FROM \`HrChecklistTask\` t JOIN \`HrChecklistRun\` r ON r.id = t.runId
  WHERE r.kind = 'ONBOARDING' AND r.status = 'OPEN' AND t.status IN ('TODO', 'BLOCKED') AND t.dueDate < ${today.toISOString().slice(0, 10)}
  ORDER BY t.dueDate`;

async function checklistNumbers(today: Date): Promise<Pick<HrJoiningNumbers, "checklist" | "overdueByOwner">> {
  const inRuns = await openRunTasks();
  const [byStatus, overdue] = await Promise.all([
    prisma.hrChecklistTask.groupBy({ by: ["status"], where: inRuns, _count: { _all: true } }),
    prisma.hrChecklistTask.groupBy({ by: ["ownerRole"], where: { ...inRuns, ...overdueWhere(today) }, _count: { _all: true } })
  ]);
  // A skipped task is not waiting for anybody.
  const counted = byStatus.filter((s) => s.status !== "SKIPPED");
  return {
    checklist: { done: counted.find((s) => s.status === "DONE")?._count._all ?? 0, total: counted.reduce((sum, s) => sum + s._count._all, 0) },
    overdueByOwner: hrChecklistOwnerRoles.flatMap((owner) => {
      const tasks = overdue.find((o) => o.ownerRole === owner)?._count._all ?? 0;
      return tasks > 0 ? [{ owner, tasks }] : [];
    })
  };
}

/** What the people who are still to join have sent, and what they were asked for and have not sent. */
async function documentNumbers(): Promise<HrJoiningNumbers["documents"]> {
  if (!(await isHrmsModuleOn("documents"))) return { toCheck: 0, missing: 0 };
  const [settings, joiners] = await Promise.all([getHrJoiningSettings(), prisma.hrPreJoiner.findMany({ where: { status: "ACCEPTED", erasedAt: null }, select: { id: true, employmentType: true } })]);
  const counts = { toCheck: 0, missing: 0 };
  for (const joiner of joiners) {
    const { rules } = await hrRulesOfJoiner(prisma, joiner, settings);
    const asked = await hrJoinerDocuments(prisma, joiner.id, rules);
    counts.toCheck += asked.filter((d) => d.file?.status === "PENDING").length;
    counts.missing += asked.filter((d) => d.required && d.file === null).length;
  }
  return counts;
}

async function dropOutNumbers(today: Date): Promise<HrJoiningNumbers["dropOuts"]> {
  const since = { gte: new Date(today.getTime() - DROP_OUT_DAYS * DAY_MS) };
  const [accepted, withdrawn] = await Promise.all([
    prisma.hrPreJoiner.count({ where: { acceptedAt: since } }),
    prisma.hrPreJoiner.groupBy({ by: ["withdrawReason"], where: { status: "WITHDRAWN", acceptedAt: { not: null }, withdrawnAt: since }, _count: { _all: true } })
  ]);
  const byReason = hrPreJoinerWithdrawReasons.flatMap((reason) => {
    const count = withdrawn.find((w) => w.withdrawReason === reason)?._count._all ?? 0;
    return count > 0 ? [{ reason, count }] : [];
  });
  return { count: withdrawn.reduce((sum, w) => sum + w._count._all, 0), accepted, byReason };
}

export async function getHrJoiningNumbers(viewer: HrHiringActor): Promise<HrJoiningNumbers> {
  assertHrReads(viewer);
  const today = hrToday();
  const [month, checklist, documents, dropOuts, questionsWaiting] = await Promise.all([
    monthNumbers(today),
    checklistNumbers(today),
    documentNumbers(),
    dropOutNumbers(today),
    prisma.hrJoinerQuestion.count({ where: { answeredAt: null } })
  ]);
  return { ...month, ...checklist, documents, dropOuts, questionsWaiting };
}
