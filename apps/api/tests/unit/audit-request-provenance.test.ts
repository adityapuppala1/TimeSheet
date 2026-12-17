/**
 * HRMS known-gap fix A1: an `hr.*` audit row written while serving a request carries the request's device (a truncated,
 * sanitised user agent) and, where the caller passed none, its IP (hr.transfer_exported wrote none before). The request's
 * provenance rides on the tenant context (middleware/tenant.ts), so it survives multer (preserveTenantContext) and needs no
 * call site to change. Pinned: hr.* only; a USER actor only (a system row written inside a request is not the requester's);
 * an explicit IP always wins; outside a request (a worker) nothing is added; control characters and anything outside
 * printable ASCII are dropped and the result is cut to 255 characters. Invented values only.
 */
import { describe, expect, it } from "vitest";
import { tenantContext, type TenantContext } from "../../src/config/tenant-context.js";
import { auditTx } from "../../src/services/audit.service.js";
import { HR_AUDIT_USER_AGENT_MAX, sanitiseAuditUserAgent, tenantRequestProvenanceOf } from "../../src/config/request-provenance.js";

function capture() {
  const rows: Record<string, unknown>[] = [];
  const tx = { auditLog: { create: async (args: { data: Record<string, unknown> }) => void rows.push(args.data) } };
  return { rows, tx: tx as never };
}

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ctx = (request?: TenantContext["request"]): TenantContext => ({ orgId: "org-1", orgSlug: "acme", client: {} as never, ...(request ? { request } : {}) });
const inRequest = <T>(request: TenantContext["request"], fn: () => Promise<T>) => tenantContext.run(ctx(request), fn);

describe("hr.* rows carry the request's device and IP", () => {
  it("adds the user agent, and the IP when the caller passed none (hr.transfer_exported)", async () => {
    const { rows, tx } = capture();
    await inRequest({ ip: "203.0.113.9", userAgent: CHROME }, () => auditTx(tx, "u-1", "hr.transfer_exported", "Workspace", "holidays", { dataset: "holidays" }));
    expect(rows[0]).toMatchObject({ action: "hr.transfer_exported", ipAddress: "203.0.113.9", userAgent: CHROME });
  });

  it("keeps an IP the caller passed (never overwritten by the request's)", async () => {
    const { rows, tx } = capture();
    await inRequest({ ip: "203.0.113.9", userAgent: CHROME }, () => auditTx(tx, "u-1", "hr.profile_revealed", "EmployeeProfile", "u-2", { subjectUserId: "u-2" }, { ipAddress: "198.51.100.1" }));
    expect(rows[0]).toMatchObject({ ipAddress: "198.51.100.1", userAgent: CHROME });
  });

  it("adds nothing to a non-HR row, to a system actor's row, or outside a request", async () => {
    const { rows, tx } = capture();
    await inRequest({ ip: "203.0.113.9", userAgent: CHROME }, async () => {
      await auditTx(tx, "u-1", "user.updated", "User", "u-2", {});
      await auditTx(tx, undefined, "hr.checklist_started", "HrChecklistRun", "r-1", { runId: "r-1" }, { actorType: "SYSTEM", actorLabel: "hr-checklist" });
    });
    await tenantContext.run(ctx(), () => auditTx(tx, "u-1", "hr.profile_revealed", "EmployeeProfile", "u-2", {}));
    await auditTx(tx, "u-1", "hr.profile_revealed", "EmployeeProfile", "u-2", {});
    for (const row of rows) {
      expect(row).not.toHaveProperty("userAgent");
      expect(row.ipAddress).toBeUndefined();
    }
  });

  it("a request without a user agent records only the IP", async () => {
    const { rows, tx } = capture();
    await inRequest({ ip: "203.0.113.9" }, () => auditTx(tx, "u-1", "hr.data_exported", "User", "u-2", { subjectUserId: "u-2" }));
    expect(rows[0]).toMatchObject({ ipAddress: "203.0.113.9" });
    expect(rows[0]).not.toHaveProperty("userAgent");
  });
});

describe("sanitising the user agent", () => {
  it("drops control characters and anything outside printable ASCII, squeezes spaces, and cuts to 255", () => {
    expect(sanitiseAuditUserAgent("Mozilla/5.0\r\n\tInjected: yes\u0000 é\u{1F600} end")).toBe("Mozilla/5.0 Injected: yes end");
    expect(sanitiseAuditUserAgent("x".repeat(400))).toHaveLength(HR_AUDIT_USER_AGENT_MAX);
    expect(HR_AUDIT_USER_AGENT_MAX).toBe(255);
    for (const blank of [undefined, null, "", "   ", "\u0000\u0001", 42 as unknown as string]) expect(sanitiseAuditUserAgent(blank)).toBeUndefined();
  });

  it("reads the request's IP and user agent (sanitised) once, when the tenant context is created", () => {
    const req = { ip: "203.0.113.9", get: (h: string) => (h.toLowerCase() === "user-agent" ? `${CHROME}\n` : undefined) };
    expect(tenantRequestProvenanceOf(req as never)).toEqual({ ip: "203.0.113.9", userAgent: CHROME });
    expect(tenantRequestProvenanceOf({ ip: undefined, get: () => undefined } as never)).toEqual({});
  });
});
