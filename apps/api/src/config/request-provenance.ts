/**
 * HRMS known-gap fix A1: where a request came from (its IP and its device), read once when the tenant context is created
 * (middleware/tenant.ts) and carried on that context, so services/audit.service.ts can stamp it on every `hr.*` audit row
 * without any of the ~180 audit call sites changing. Riding on the tenant context (rather than a second AsyncLocalStorage)
 * means it survives multer exactly as the tenant does (middleware/upload.ts preserveTenantContext).
 *
 * THE USER AGENT is personal data of the person acting, kept only as much as the data access log needs to say "Chrome on
 * Windows 10/11": control characters and anything outside printable ASCII are dropped (a header cannot smuggle a line
 * break or a look-alike into a CSV or a log), runs of spaces are squeezed, and the result is cut to the column's 255
 * characters. An erase clears it with the IP (services/hr-retention/audit-scrub.ts).
 *
 * Imports nothing that leads back to config/prisma.ts (tenant-context.ts imports this file's type).
 */
import type { Request } from "express";

/** AuditLog.userAgent is VARCHAR(255). */
export const HR_AUDIT_USER_AGENT_MAX = 255;

export interface TenantRequestProvenance {
  ip?: string;
  /** Already sanitised (sanitiseAuditUserAgent). */
  userAgent?: string;
}

/** Printable ASCII only, spaces squeezed, at most 255 characters; undefined when nothing is left. */
export function sanitiseAuditUserAgent(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw
    .replace(/[^\x20-\x7E]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim()
    .slice(0, HR_AUDIT_USER_AGENT_MAX)
    .trimEnd();
  return clean.length > 0 ? clean : undefined;
}

/** The request's provenance for the tenant context: only the keys that have a value. */
export function tenantRequestProvenanceOf(req: Pick<Request, "ip" | "get">): TenantRequestProvenance {
  const userAgent = sanitiseAuditUserAgent(req.get("user-agent"));
  return {
    ...(typeof req.ip === "string" && req.ip.length > 0 ? { ip: req.ip } : {}),
    ...(userAgent ? { userAgent } : {})
  };
}
