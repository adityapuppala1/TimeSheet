/** Who could be the second person of a pay change now (programme phase 8 D18): hr:approve AND hr:pay in one role, else the super admin fallback as it is set. */
import { permissions, type HrOrgPerson } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { eligibleCheckerIds } from "../hr-change/hr-change.service.js";
import { loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { getHrmsSettings } from "../hrms-settings.service.js";

export async function payApproverIds(excludeIds: readonly string[]): Promise<string[]> {
  const [{ regular, superAdmins }, settings] = await Promise.all([eligibleCheckerIds(excludeIds, permissions.HR_PAY), getHrmsSettings()]);
  if (regular.length > 0) return regular;
  return settings.checkerFallbackToSuperAdmin ? superAdmins : [];
}

const NAMES_SHOWN = 20;
export async function payApprovers(excludeIds: readonly string[]): Promise<HrOrgPerson[]> {
  const ids = (await payApproverIds(excludeIds)).slice(0, NAMES_SHOWN);
  return [...(await loadHrOrgPeople(prisma, ids)).values()].sort((a, b) => a.name.localeCompare(b.name));
}
