/** Working in a workspace without a request: for open connections, and for what follows a change of an account. */
import { controlPrisma } from "../../../config/control-prisma.js";
import { getTenantClient } from "../../../config/prisma.js";
import { tenantContext } from "../../../config/tenant-context.js";
import { decryptSecret } from "../../../utils/encryption.js";

export interface Workspace {
  orgId: string;
  orgSlug: string;
  /** Opened only for each use, as in middleware/tenant.ts. */
  encryptedDsn: string;
}

/** null: the workspace may not be used now. The same two states as for a request. */
export async function lookUpWorkspace(orgId: string): Promise<Workspace | null> {
  const org = await controlPrisma.organization.findUnique({ where: { id: orgId }, select: { slug: true, status: true, database: { select: { encryptedDsn: true } } } });
  if (!org?.database || (org.status !== "ACTIVE" && org.status !== "GRACE")) return null;
  return { orgId, orgSlug: org.slug, encryptedDsn: org.database.encryptedDsn };
}

/** The client is asked for each time: one that was kept could have been closed since. */
export async function inWorkspace<T>({ orgId, orgSlug, encryptedDsn }: Workspace, work: () => Promise<T>): Promise<T> {
  const client = await getTenantClient(orgId, decryptSecret(encryptedDsn));
  return tenantContext.run({ orgId, orgSlug, client }, work);
}
