/** One "opened" row a person, sensitive report and day: the row first, then its mark, as services/hr-access-report/record-views.ts does. */
import type { HrReportKey } from "@timesheet/shared";
import { tenantContext } from "../../../config/tenant-context.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { audit } from "../../audit.service.js";
import { ipOf } from "../../hr-organisation/org-shared.js";
import { hrRateLimitCounter } from "../../hr-rate-limit-counter.js";
import { logBusy, type InsightViewer } from "../viewer.js";

const DAY_MS = 86_400_000;

export async function recordOpened(viewer: InsightViewer, key: HrReportKey, day: string): Promise<void> {
  const mark = `hr-report:${tenantContext.getStore()?.orgId ?? "-"}:${key}:${viewer.id.toLowerCase()}:${day}`;
  const now = new Date();
  const seen = await hrRateLimitCounter().get(mark, now).catch(() => null);
  if (seen !== null) return;
  await audit(viewer.id, "hr.report_opened", "HrReport", key, { report: key }, ipOf(viewer)).catch((error: unknown) => {
    console.error(`[hr-insights] an opened report could not be recorded: ${errorCodeOf(error)}`);
    throw logBusy("This could not be recorded, so it was not opened. Try again.");
  });
  await hrRateLimitCounter()
    .increment(mark, DAY_MS, now)
    .catch((error: unknown) => {
      console.warn(`[hr-insights] an opened report could not be marked: ${errorCodeOf(error)}`);
    });
}
