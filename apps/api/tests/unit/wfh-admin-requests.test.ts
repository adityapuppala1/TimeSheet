/**
 * 7.6 work from home: the admin list of open requests (GET /api/attendance/wfh/requests), which is how
 * an administrator reaches an APPROVED request to cancel it. Admins only; open statuses only; one
 * quarter; the reason is included (admins may decide any request). Prisma is mocked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
vi.mock("../../src/config/prisma.js", () => ({ prisma: { workFromHomeRequest: { findMany: (...a: unknown[]) => findMany(...a) } } }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" }) }));
vi.mock("../../src/services/plan-limits.service.js", () => ({ isPlanningCapabilityAllowed: async () => true }));
vi.mock("../../src/services/attendance-punch.service.js", () => ({ assertAttendanceOn: async () => undefined, isAttendanceOn: async () => true }));
const settings = { wfhEnabled: true };
vi.mock("../../src/services/attendance-settings.service.js", async (orig) => ({
  ...(await orig<typeof import("../../src/services/attendance-settings.service.js")>()),
  getAttendanceSettings: async () => settings
}));

const { listWfhRequests } = await import("../../src/services/work-from-home.service.js");

const row = (over: Record<string, unknown> = {}) => ({
  id: "w1",
  userId: "u1",
  user: { id: "u1", name: "Asha", email: "asha@x.io", avatarUrl: null },
  startDate: new Date("2026-11-10T00:00:00Z"),
  endDate: new Date("2026-11-11T00:00:00Z"),
  days: 2,
  dayKeys: ["2026-11-10", "2026-11-11"],
  quarter: "2026-Q4",
  reason: "Plumber visit",
  status: "APPROVED",
  overQuota: false,
  source: "WEB",
  approverId: "m1",
  decidedById: "m1",
  onBehalfOfId: null,
  decidedAt: new Date("2026-11-01T00:00:00Z"),
  decisionNote: null,
  cancelledAt: null,
  cancelledById: null,
  cancelReason: null,
  createdAt: new Date("2026-10-30T00:00:00Z"),
  ...over
});

beforeEach(() => {
  findMany.mockReset().mockResolvedValue([row()]);
  settings.wfhEnabled = true;
});

describe("listWfhRequests", () => {
  it("refuses anyone but an admin or super admin", async () => {
    for (const role of ["EMPLOYEE", "MANAGER", "TEAM_LEAD"]) {
      await expect(listWfhRequests({ id: "x", role }, "2026-Q4")).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(findMany).not.toHaveBeenCalled();
  });

  it("asks for open requests of the quarter (and one person when given), with ids and the reason", async () => {
    const out = await listWfhRequests({ id: "a", role: "ADMIN" }, "2026-Q4", "u1");
    const where = findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ quarter: "2026-Q4", status: { in: ["PENDING", "APPROVED"] }, userId: "u1" });
    expect(out.items[0]).toMatchObject({ id: "w1", status: "APPROVED", startDate: "2026-11-10", reason: "Plumber visit" });
    await listWfhRequests({ id: "s", role: "SUPER_ADMIN" }, "2026-Q4");
    expect(findMany.mock.calls[1][0].where).not.toHaveProperty("userId");
  });

  it("is refused while work from home is off", async () => {
    settings.wfhEnabled = false;
    await expect(listWfhRequests({ id: "a", role: "ADMIN" }, "2026-Q4")).rejects.toMatchObject({ statusCode: 403 });
  });
});
