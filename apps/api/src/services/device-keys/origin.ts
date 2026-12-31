/**
 * The address a phone's key is used at. The app signs the one it has opened, and here it is compared with the `Origin` of the request. So a page at another address, which shows itself as
 * this workspace, gets a signature that is worth nothing here.
 *
 * TWO THINGS HAVE TO BE TRUE OF IT. This deployment trusts it (middleware/origin-check.ts), and it leads to THIS workspace. The first alone is not enough: every company's own domain is
 * trusted, also the one of another customer. A request may claim any `Origin`; what it can't do is have the phone sign another one than it has opened.
 */
import type { Request } from "express";
import { DEVICE_KEY_CODES } from "@timesheet/shared";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { requestOriginAllowed } from "../../middleware/origin-check.js";
import { resolveRequestOrgSlug } from "../../middleware/tenant.js";

const refused = () => new AppError(403, "This request came from an address this workspace does not use.", { code: DEVICE_KEY_CODES.ORIGIN });

export async function deviceKeyOrigin(req: Request): Promise<string> {
  const sent = req.headers.origin;
  if (!sent || !URL.canParse(sent) || !requestOriginAllowed(sent, req.headers.host)) throw refused();
  const { origin, host } = new URL(sent);
  const { slug } = await resolveRequestOrgSlug({ headers: { host } });
  // The host without letters it can't have is as the browser writes it, so both sides mean the same bytes.
  if (slug !== requireTenantContext().orgSlug || origin === "null" || origin.length > 255) throw refused();
  return origin;
}
