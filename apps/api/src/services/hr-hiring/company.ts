/** The workspace's name, as people outside read it: the careers page and the emails to candidates. */
import { controlPrisma } from "../../config/control-prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";

export async function hrCompanyName(): Promise<string> {
  const org = await controlPrisma.organization.findUnique({ where: { id: requireTenantContext().orgId }, select: { name: true } });
  return org?.name ?? "our company";
}
