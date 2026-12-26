/** A posting whose job took its last application yesterday comes down, so that nobody applies in vain. The job itself stays open. */
import { prisma } from "../../config/prisma.js";
import { hrOrgTransaction } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { dayOf, HR_BY_HAND, lockHrService } from "./core.js";
import { queueHrTakeBackTx } from "./queue.js";

export async function closeEndedHrPostings(now: Date = new Date()): Promise<number> {
  const open = await prisma.hrServiceRequest.findMany({ where: { kind: "JOB_BOARD", status: "OPEN", provider: { not: HR_BY_HAND } }, orderBy: { id: "asc" }, select: { id: true, jobId: true } });
  const ended = await prisma.hrJob.findMany({ where: { id: { in: open.map((r) => r.jobId) }, closesOn: { lt: hrToday() } }, select: { id: true, closesOn: true } });
  const lastDay = new Map(ended.map((j) => [j.id, dayOf(j.closesOn)]));
  let closed = 0;
  for (const { id, jobId } of open) {
    if (!lastDay.has(jobId)) continue;
    await hrOrgTransaction(async (tx) => {
      const row = await lockHrService(tx, id);
      // One that is being taken down already keeps its own pace.
      if (row?.status !== "OPEN" || (await tx.hrServiceTask.count({ where: { requestId: id, action: "CLOSE", status: { not: "DONE" } } })) > 0) return;
      await queueHrTakeBackTx(tx, row, "CLOSE", `last-day-${lastDay.get(jobId)}-${row.version}`, now);
      closed += 1;
    });
  }
  return closed;
}
