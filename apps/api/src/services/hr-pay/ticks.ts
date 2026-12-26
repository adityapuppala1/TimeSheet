/** What the hourly HR worker does for pay (programme phase 8 D21, D22, D26). What was approved is written even while the module is off. */
import { requireTenantContext } from "../../config/tenant-context.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { applyOpenRounds } from "./apply-round.js";
import { applyDuePromotions, tellStartedPay } from "./started.js";

async function part(what: string, work: () => Promise<number>): Promise<void> {
  const org = requireTenantContext().orgSlug;
  try {
    const done = await work();
    if (done > 0) console.info(`[hr-pay] ${org}: ${what}: ${done}`);
  } catch (error) {
    console.error(`[hr-pay] ${org}: ${what} failed: ${errorCodeOf(error)}`);
  }
}

/** Hourly, for one workspace. Never throws. */
export async function runHrPayHourly(): Promise<void> {
  await part("pay reviews applied", applyOpenRounds);
  await part("promotions applied", applyDuePromotions);
  if (!(await isHrmsModuleOn("pay").catch(() => false))) return;
  await part("people told", tellStartedPay);
}
