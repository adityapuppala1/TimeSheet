/**
 * OpenUI confirm: GET /leave/inbox/:id (one request I could decide) and the openui-event limiter.
 */
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addType, addUser, credit, emptyWorld, fakePrisma, type LeaveWorld } from "../helpers/leave-world.js";

let world: LeaveWorld = emptyWorld();
let client: Record<string, unknown> = fakePrisma(world);
let me = { id: "emp", name: "emp", email: "emp@x.io", role: "EMPLOYEE", permissions: [] as string[] };
let grants: string[] = [];
const entitlements: Record<string, boolean> = {};

vi.mock("../../src/config/prisma.js", () => ({ prisma: new Proxy({}, { get: (_t, key: string) => client[key] }) }));
vi.mock("../../src/config/tenant-context.js", async () => ({
  ...(await vi.importActual<typeof import("../../src/config/tenant-context.js")>("../../src/config/tenant-context.js")),
  requireTenantContext: () => ({ orgId: "org-1", orgSlug: "acme" })
}));
vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { ...me } as never;
      next();
    }
  };
});
vi.mock("../../src/services/plan-limits.service.js", () => ({
  isPlanningCapabilityAllowed: async (_o: string, cap: string) => Boolean(entitlements[cap]),
  getPlanningEntitlements: async () => ({ ...entitlements })
}));
vi.mock("../../src/services/planning.service.js", () => ({ getPlanningSettings: async () => ({ workingDays: [1, 2, 3, 4, 5], defaultWeeklyCapacityHours: 40 }) }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: async () => undefined }));
vi.mock("../../src/services/domain-events.js", () => ({ emitDomainEvent: () => undefined }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async () => undefined }));
vi.mock("../../src/services/attendance-ingest.service.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/services/attendance-ingest.service.js")>("../../src/services/attendance-ingest.service.js");
  return { ...actual, assertIngestAllowed: async () => undefined };
});
const deletedUploads: string[] = [];
vi.mock("../../src/services/attachment-storage.service.js", () => ({
  processUpload: async (file: { originalname: string }) => ({
    url: `/uploads/org-1/${file.originalname}`, fileName: file.originalname, mimeType: "application/pdf", sizeBytes: 4, storageKey: `org-1/x__leave-emp__${file.originalname}`
  })
}));
vi.mock("../../src/services/leave-upload-cleanup.service.js", () => ({
  deleteStoredLeaveUpload: async (key: string) => { deletedUploads.push(key); }
}));
vi.mock("../../src/utils/encryption.js", () => ({ decryptSecret: (s: string) => s, encryptSecret: (s: string) => s }));

const { leaveRouter } = await import("../../src/controllers/leave.controller.js");
const { publicLeaveRouter } = await import("../../src/controllers/public-leave.controller.js");
const { handleAttendanceWebhook, signAttendancePayload } = await import("../../src/services/attendance-webhook.service.js");
const { errorHandler } = await import("../../src/middleware/error.js");

function app() {
  const a = express();
  a.use(express.json());
  a.use("/leave", leaveRouter);
  a.use("/public", (req, _res, next) => {
    (req as unknown as { apiKey: unknown }).apiKey = { id: "key-1", scope: "WRITE", grants };
    next();
  }, publicLeaveRouter);
  a.use(errorHandler);
  return a;
}

const as = (id: string) => {
  const u = world.users.find((x) => x.id === id)!;
  me = { id, name: id, email: u.email, role: u.role.name, permissions: [] };
};

beforeEach(() => {
  world = emptyWorld();
  client = fakePrisma(world);
  Object.assign(entitlements, { leaveManagementEnabled: true, attendanceIntegrationsEnabled: true, attendanceEnabled: true });
  grants = [];
  addUser(world, { id: "super", role: "SUPER_ADMIN" });
  addUser(world, { id: "mgr", role: "MANAGER" });
  addUser(world, { id: "other-mgr", role: "MANAGER" });
  addUser(world, { id: "emp", managerId: "mgr" });
  addUser(world, { id: "admin", role: "ADMIN" });
  addType(world, { code: "PL", annualQuota: 12 });
  credit(world, "emp", "type-PL", 2027, 12, "ACCRUAL", "k2");
  as("emp");
});

const future = { leaveTypeCode: "PL", startDate: "2027-01-04", endDate: "2027-01-06", reason: "Surgery follow-up (medical)" };

const REQ_ID = "33333333-3333-4333-8333-333333333333";

async function applied(): Promise<string> {
  const res = await request(app()).post("/leave/me/requests").field("leaveTypeCode", future.leaveTypeCode)
    .field("startDate", future.startDate).field("endDate", future.endDate).field("reason", future.reason)
    .attach("document", Buffer.from("%PDF"), "medical.pdf");
  expect(res.status).toBe(201);
  // The in-memory world mints readable ids; the route only accepts a uuid, as production ids are.
  const row = world.leaveRequest.find((r) => r.id === res.body.request.id)!;
  row.id = REQ_ID;
  return REQ_ID;
}

describe("GET /leave/inbox/:id: only a request I could decide", () => {
  it("the captured approver gets 200 with the confirm facts only (no reason, note, document)", async () => {
    const id = await applied();
    as("mgr");
    const res = await request(app()).get(`/leave/inbox/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: "PENDING", days: 3, balanceAfter: 9, leaveType: { code: "PL" }, user: { id: "emp" } });
    expect(Object.keys(res.body).sort()).toEqual(
      ["balanceAfter", "days", "endDate", "endHalf", "id", "leaveType", "punchDays", "startDate", "startHalf", "status", "user"].sort()
    );
    expect(JSON.stringify(res.body)).not.toMatch(/Surgery|medical\.pdf|uploads/);
  });

  it("the requester themself (employee) gets 404 for their own request", async () => {
    const id = await applied();
    expect((await request(app()).get(`/leave/inbox/${id}`)).status).toBe(404);
  });

  it("another employee gets 404", async () => {
    const id = await applied();
    addUser(world, { id: "emp2", managerId: "mgr" });
    as("emp2");
    expect((await request(app()).get(`/leave/inbox/${id}`)).status).toBe(404);
  });

  it("a manager of another team gets the same 404 as a made-up id", async () => {
    const id = await applied();
    as("other-mgr");
    const a = await request(app()).get(`/leave/inbox/${id}`);
    const b = await request(app()).get(`/leave/inbox/22222222-2222-4222-8222-222222222222`);
    expect([a.status, b.status]).toEqual([404, 404]);
    expect(a.body.message).toBe(b.body.message);
  });

  it("an ADMIN who is not the approver gets 404 while the approver is active", async () => {
    const id = await applied();
    as("admin");
    expect((await request(app()).get(`/leave/inbox/${id}`)).status).toBe(404);
  });

  it("a non-uuid id is 404 with the same message", async () => {
    as("mgr");
    const res = await request(app()).get(`/leave/inbox/not-a-uuid`);
    expect(res.status).toBe(404);
    expect(res.body.message).toBe("Leave request not found");
  });
});

describe("openUiEventRateLimit", () => {
  it("returns 429 once a user passes the per-minute threshold, per user", async () => {
    const { openUiEventRateLimit, OPENUI_EVENTS_PER_MINUTE } = await import("../../src/middleware/ai-rate-limit.js");
    let who = "u-limit-1";
    const a = express();
    a.use((req, _res, next) => { req.user = { id: who } as never; next(); });
    a.post("/e", openUiEventRateLimit, (_req, res) => { res.json({ ok: true }); });
    for (let i = 0; i < OPENUI_EVENTS_PER_MINUTE; i++) expect((await request(a).post("/e")).status).toBe(200);
    expect((await request(a).post("/e")).status).toBe(429);
    who = "u-limit-2";
    expect((await request(a).post("/e")).status).toBe(200);
  });
});
