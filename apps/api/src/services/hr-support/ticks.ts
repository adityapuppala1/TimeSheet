/**
 * What the HR workers do for the support modules (programme phase 7 D10, D14, D19, D21, D30): hourly in the exit worker's tick, daily
 * with the shredded files. Each part is on its own: one that fails never stops another, or the caller. Nothing here logs a count of
 * private reports, not even in the server's log.
 */
import { requireTenantContext } from "../../config/tenant-context.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { sweepShreddedReceipts } from "../hr-expenses/claims.service.js";
import { runHrCaseTick, sweepShreddedCaseFiles } from "../hr-helpdesk/case-worker.js";
import { hrSupportAiOn } from "../hr-organisation/ai-features.js";
import { erasePrivateReports, sweepShreddedPrivateFiles, tendPrivateReports } from "../hr-private-cases/maintenance.js";
import { readNewPolicies } from "../hr-support-ai/policy-sections.js";

const LOG = "[hr-support]";

async function part(what: string, work: () => Promise<string | null>): Promise<void> {
  const org = requireTenantContext().orgSlug;
  try {
    const done = await work();
    if (done !== null) console.info(`${LOG} ${org}: ${done}`);
  } catch (error) {
    console.error(`${LOG} ${org}: ${what} failed: ${errorCodeOf(error)}`);
  }
}

const tendCommittee = async (now?: Date): Promise<null> => {
  await tendPrivateReports(now);
  return null;
};

export async function runHrSupportHourly(now: Date = new Date()): Promise<void> {
  await part("the case tick", async () => {
    const { escalated, reminded, resolved, closed } = await runHrCaseTick(now);
    return escalated + reminded + resolved + closed === 0 ? null : `cases: ${escalated} escalated, ${reminded} reminded, ${resolved} resolved, ${closed} closed.`;
  });
  await part("the committee tick", () => tendCommittee(now));
  await part("reading the policies", async () => {
    const { policyAnswers, caseReply } = await hrSupportAiOn();
    if (policyAnswers || caseReply) await readNewPolicies();
    return null;
  });
}

export async function runHrSupportDaily(now: Date = new Date()): Promise<void> {
  await part("the committee sweep", async () => {
    await erasePrivateReports(now);
    await sweepShreddedPrivateFiles();
    return null;
  });
  await part("the file sweep", async () => {
    const removed = [await sweepShreddedCaseFiles(), await sweepShreddedReceipts()].reduce((a, b) => a + b, 0);
    return removed === 0 ? null : `removed ${removed} shredded file(s).`;
  });
}

/** After a member left the committee: whoever sent a report that nobody can read now is told, without the caller learning of it. */
export function tellWhoLostTheirReaders(): void {
  runInBackground(part("the committee tick", () => tendCommittee()), LOG);
}
