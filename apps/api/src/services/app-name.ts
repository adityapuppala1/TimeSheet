/** What the app calls itself in a workspace: on the sign-in page, under its icon on a phone, and on top of a push. */
import { controlPrisma } from "../config/control-prisma.js";
import { env } from "../config/env.js";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { ShortCache } from "../utils/short-cache.js";

const PRODUCT = "TimeSphere";
const KEPT_MS = 60_000;
const names = new ShortCache<string>(KEPT_MS);

/**
 * The organisation's own name, in multi-org mode (or for any non-default tenant). Two workspaces open in one browser looked
 * identical — the sidebar said "TimeSphere" in both — so a person could not tell which tenant a tab
 * was showing. Single-org installs get null and keep their tagline: "Default Organization" there
 * names nothing the person chose. Public: the hostname already names it.
 */
export async function readWorkspaceName(): Promise<string | null> {
  const tenant = requireTenantContext();
  // Without ROOT_DOMAIN a second workspace is still reachable in dev (`acme.localhost`), so any
  // tenant other than the default one is named even then.
  if (!env.ROOT_DOMAIN && tenant.orgSlug === env.DEFAULT_ORG_SLUG) return null;
  const org = await controlPrisma.organization.findUnique({ where: { id: tenant.orgId }, select: { name: true } });
  return org?.name ?? null;
}

/** Up to a minute old. */
export const appName = (): Promise<string> =>
  names.get(requireTenantContext().orgId, async () => {
    const [branding, workspace] = await Promise.all([prisma.workspaceBranding.findUnique({ where: { id: "global" }, select: { displayName: true } }), readWorkspaceName()]);
    return branding?.displayName ?? workspace ?? PRODUCT;
  });
/** The name was changed. */
export const forgetAppName = (orgId: string): void => names.forget(orgId);
