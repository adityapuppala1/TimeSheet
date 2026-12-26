/** Kiosks at the route: an HR admin may add one and give one a new token, and the super admins are told each time. */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actor = { id: "hana", name: "Hana", role: "HR_ADMIN", permissions: ["hr:config"] };
const told: Array<{ userIds: string[]; category: string; title: string; link?: string }> = [];
const audits: string[] = [];
const holders = vi.fn();
const kiosk = { id: "k1", name: "Front door", siteId: null, site: null, tokenHint: "abcd", revokedAt: null, lastSeenAt: null, createdAt: new Date() };

vi.mock("../../src/middleware/auth.js", async (orig) => ({
  ...(await orig<typeof import("../../src/middleware/auth.js")>()),
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { ...actor } as never;
    next();
  }
}));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    attendanceKiosk: { create: async ({ data }: any) => ({ ...kiosk, name: data.name }), findUnique: async () => kiosk, update: async () => kiosk },
    user: { findMany: (...a: unknown[]) => holders(...a) }
  }
}));
vi.mock("../../src/services/audit.service.js", () => ({ audit: async (_a: string, action: string) => void audits.push(action) }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchInAppToMany: async (n: (typeof told)[number]) => told.push(n), dispatchNotification: async () => undefined }));
vi.mock("../../src/services/attendance-settings.service.js", async (orig) => ({
  ...(await orig<typeof import("../../src/services/attendance-settings.service.js")>()),
  assertAttendanceEntitled: async () => undefined
}));

const { kioskAdminRouter } = await import("../../src/controllers/attendance-kiosk.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const app = () => express().use(express.json()).use("/kiosks", kioskAdminRouter).use(errorHandler);

beforeEach(() => {
  actor.role = "HR_ADMIN";
  told.length = audits.length = 0;
  holders.mockReset().mockResolvedValue([{ id: "sara" }]);
});

describe("kiosks added or re-issued by an HR admin", () => {
  it("the super admins are told in the app, and it is audited", async () => {
    const created = await request(app()).post("/kiosks").send({ name: "Front door" });
    expect(created.status).toBe(201);
    expect(created.body.token).toBeTruthy();
    expect((await request(app()).post("/kiosks/k1/rotate")).status).toBe(200);
    expect(audits).toEqual(["attendance.kiosk_created", "attendance.kiosk_rotated"]);
    expect(told.map((n) => [n.category, n.userIds, n.title])).toEqual([
      ["admin.notice", ["sara"], "Hana added a kiosk"],
      ["admin.notice", ["sara"], "Hana gave a kiosk a new token"]
    ]);
    expect(JSON.stringify(holders.mock.calls[0])).toContain("SUPER_ADMIN");
    // Never the token itself.
    expect(JSON.stringify(told)).not.toContain(created.body.token);
  });

  it("a super admin's own kiosk tells nobody", async () => {
    actor.role = "SUPER_ADMIN";
    await request(app()).post("/kiosks").send({ name: "Front door" });
    expect(told).toEqual([]);
  });
});
