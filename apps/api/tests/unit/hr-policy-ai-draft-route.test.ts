/**
 * HR policies item 7: POST /api/attendance/transfer/policy/ai-draft through the real router, the real
 * upload middleware, the real text extraction (.txt), the real sanitiser and the REAL policy dry run
 * (data-transfer.service.ts#transferPolicy). Only the model call (ai.service.js#draftHrPolicyChunk),
 * the AI gate, Prisma, the plan and the audit writer are stand-ins.
 *
 * What is pinned: only a super admin gets in; the mode is checked; the plan and AI gates refuse before
 * the file is read; a scanned (textless) file and an over-long one are refused with their messages;
 * the draft never writes anything; a long document is read in parts and merged; the audit row carries
 * counts, never text or a file name.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";

let currentRole = "SUPER_ADMIN";
const entitlements = { attendanceEnabled: true, leaveManagementEnabled: true, attendanceIntegrationsEnabled: false, attendanceAiInsightsEnabled: false, hrPoliciesEnabled: true };
const auditFn = vi.fn().mockResolvedValue(undefined);
const aiReady = vi.fn().mockResolvedValue(undefined);
const draftChunk = vi.fn();
const scanUpload = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ scanned: false, clean: true }));
const writes = {
  leaveTypeCreate: vi.fn(),
  leaveTypeUpdate: vi.fn(),
  calendarCreate: vi.fn(),
  calendarUpdate: vi.fn(),
  holidayUpsert: vi.fn(),
  transaction: vi.fn()
};

vi.mock("../../src/middleware/auth.js", async () => {
  const actual = await vi.importActual<typeof import("../../src/middleware/auth.js")>("../../src/middleware/auth.js");
  return {
    ...actual,
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { id: "u-1", name: "Root", email: "r@x.io", role: currentRole, permissions: [] } as never;
      next();
    }
  };
});
vi.mock("../../src/middleware/ai-rate-limit.js", () => ({
  aiRateLimit: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
}));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    leaveType: {
      findMany: async () => [{ id: "lt-1", code: "SL", name: "Sick Leave", sortOrder: 30 }],
      create: (...a: unknown[]) => writes.leaveTypeCreate(...a),
      update: (...a: unknown[]) => writes.leaveTypeUpdate(...a)
    },
    holidayCalendar: {
      findUnique: async () => null,
      count: async () => 0,
      create: (...a: unknown[]) => writes.calendarCreate(...a),
      update: (...a: unknown[]) => writes.calendarUpdate(...a),
      updateMany: (...a: unknown[]) => writes.calendarUpdate(...a)
    },
    holiday: { upsert: (...a: unknown[]) => writes.holidayUpsert(...a) },
    globalAttendanceSettings: { upsert: async () => ({}), findUnique: async () => ({}) },
    $transaction: (...a: unknown[]) => writes.transaction(...a)
  }
}));
vi.mock("../../src/config/tenant-context.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/config/tenant-context.js")>()),
  requireTenantContext: () => ({ orgId: "org-1" })
}));
vi.mock("../../src/services/plan-limits.service.js", () => ({
  getPlanningEntitlements: async () => ({ ...entitlements }),
  isPlanningCapabilityAllowed: async (_org: string, key: keyof typeof entitlements) => entitlements[key]
}));
vi.mock("../../src/services/virus-scan.service.js", () => ({ assertUploadIsClean: (...a: unknown[]) => scanUpload(...a) }));
vi.mock("../../src/services/audit.service.js", () => ({ audit: (...a: unknown[]) => auditFn(...a) }));
vi.mock("../../src/services/ai.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/ai.service.js")>()),
  assertHrPolicyDraftAiReady: (...a: unknown[]) => aiReady(...a),
  draftHrPolicyChunk: (...a: unknown[]) => draftChunk(...a)
}));

const { dataTransferRouter } = await import("../../src/controllers/data-transfer.controller.js");
const { errorHandler, AppError } = await import("../../src/middleware/error.js");
const { SCANNED_MESSAGE, TOO_LONG_MESSAGE, CANCELLED_MESSAGE, draftPolicyFromDocument } = await import("../../src/services/hr-policy-ai-draft.service.js");
const { transferPolicy } = await import("../../src/services/data-transfer.service.js");
const { POLICY_DRAFT_CHUNK_CHARS } = await import("../../src/services/hr-policy-ai-draft-prompt.js");

function app() {
  const a = express();
  a.use(express.json({ limit: "2mb" }));
  a.use("/t", dataTransferRouter);
  a.use(errorHandler);
  return a;
}

const DOC = `Leave policy

Sick Leave (SL): 10 days per year. A medical certificate is required for more than 2 days.

Holidays 2026
Republic Day - 26 January 2026
Diwali (date to be announced)`;

const ANSWER = {
  draft: {
    leaveTypes: [{ code: "SL", name: "Sick Leave", annualQuota: 10, requiresDocumentAfterDays: 2 }],
    holidayCalendars: [
      {
        name: "Holidays 2026",
        maxOptionalPerYear: null,
        holidays: [
          { date: "2026-01-26", name: "Republic Day", isOptional: false },
          { date: "2026-11-08", name: "Diwali", isOptional: false }
        ]
      }
    ],
    attendanceSettings: { expectedStartMinute: null },
    leaveSettings: { leaveYearStartMonth: null }
  },
  sources: [
    { path: "leaveTypes[SL]", quote: "Sick Leave (SL): 10 days per year." },
    { path: "leaveTypes[SL].requiresDocumentAfterDays", quote: "A medical certificate is required for more than 2 days." },
    { path: "holidayCalendars[Holidays 2026].holidays[2026-01-26]", quote: "Republic Day - 26 January 2026" },
    { path: "holidayCalendars[Holidays 2026].holidays[2026-11-08]", quote: "Diwali (date to be announced)" }
  ],
  notFound: ["Leave year start month"]
};

const post = (body: string, mode: string | null = "careful", name = "policy.txt") => {
  const r = request(app()).post("/t/policy/ai-draft");
  if (mode !== null) r.field("mode", mode);
  return r.attach("file", Buffer.from(body, "utf8"), name);
};

const noWrites = () => {
  for (const fn of Object.values(writes)) expect(fn).not.toHaveBeenCalled();
};

beforeEach(() => {
  currentRole = "SUPER_ADMIN";
  Object.assign(entitlements, { attendanceEnabled: true, leaveManagementEnabled: true, hrPoliciesEnabled: true });
  auditFn.mockClear();
  aiReady.mockReset().mockResolvedValue(undefined);
  draftChunk.mockReset().mockResolvedValue({ raw: structuredClone(ANSWER), model: "test-model" });
  for (const fn of Object.values(writes)) fn.mockClear();
});

describe("POST /api/attendance/transfer/policy/ai-draft", () => {
  it("refuses everyone but a super admin, before the file is read or the AI is asked", async () => {
    for (const role of ["ADMIN", "MANAGER", "EMPLOYEE"]) {
      currentRole = role;
      expect((await post(DOC)).status).toBe(403);
    }
    expect(aiReady).not.toHaveBeenCalled();
    expect(draftChunk).not.toHaveBeenCalled();
    expect(auditFn).not.toHaveBeenCalled();
  });

  it("checks the mode", async () => {
    expect((await post(DOC, "sloppy")).status).toBe(422);
    expect((await post(DOC, null)).status).toBe(422);
    expect(draftChunk).not.toHaveBeenCalled();
  });

  it("needs attendance, leave management and HR policies in the plan, then the workspace AI", async () => {
    for (const key of ["attendanceEnabled", "leaveManagementEnabled", "hrPoliciesEnabled"] as const) {
      Object.assign(entitlements, { attendanceEnabled: true, leaveManagementEnabled: true, hrPoliciesEnabled: true, [key]: false });
      const res = await post(DOC);
      expect(res.status).toBe(403);
      expect(res.body.message).toMatch(/not included in this plan/);
    }
    expect(aiReady).not.toHaveBeenCalled();

    Object.assign(entitlements, { attendanceEnabled: true, leaveManagementEnabled: true, hrPoliciesEnabled: true });
    aiReady.mockRejectedValueOnce(new AppError(403, "AI features are disabled for this workspace."));
    const off = await post(DOC);
    expect(off.status).toBe(403);
    expect(off.body.message).toBe("AI features are disabled for this workspace.");
    expect(draftChunk).not.toHaveBeenCalled();
  });

  it("refuses a file with no readable text (a scan) and an unsupported type", async () => {
    const scanned = await post("   \n\n \f  12 \n");
    expect(scanned.status).toBe(422);
    expect(scanned.body.message).toBe(SCANNED_MESSAGE);
    expect((await post(DOC, "quick", "policy.doc")).status).toBe(422);
    expect(draftChunk).not.toHaveBeenCalled();
  });

  it("has the file scanned, and a refused one goes no further", async () => {
    const { AppError } = await import("../../src/middleware/error.js");
    scanUpload.mockRejectedValueOnce(new AppError(422, "refused by the scanner"));
    const res = await post(DOC);
    expect(res.status).toBe(422);
    expect(res.body.message).toBe("refused by the scanner");
    expect(draftChunk).not.toHaveBeenCalled();
  });

  it("refuses a document that would take more than four readings", async () => {
    const paragraph = "Policy paragraph. ".repeat(Math.ceil(POLICY_DRAFT_CHUNK_CHARS / 18 / 2));
    const long = Array.from({ length: 12 }, () => paragraph).join("\n\n");
    const res = await post(long);
    expect(res.status).toBe(422);
    expect(res.body.message).toBe(TOO_LONG_MESSAGE);
    expect(draftChunk).not.toHaveBeenCalled();
  });

  it("returns the checked draft with a dry-run preview, and writes nothing", async () => {
    const res = await post(DOC, "careful");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ mode: "careful", chunks: 1, truncated: false, conflicts: [] });
    expect(res.body.draft).toEqual({
      format: "timesphere-hr-policy",
      version: 1,
      leaveTypes: [{ code: "SL", name: "Sick Leave", annualQuota: 10, requiresDocumentAfterDays: 2 }],
      holidayCalendars: [{ name: "Holidays 2026", holidays: [{ date: "2026-01-26", name: "Republic Day", isOptional: false }] }],
      attendanceSettings: {},
      leaveSettings: {}
    });
    expect(res.body.notFound).toEqual(["Leave year start month", "Diwali: date not stated"]);
    expect(res.body.sources).toEqual(
      expect.arrayContaining([
        // Borrowed from the type's own sentence: inferred, never confirmed by it.
        { path: "leaveTypes[SL].annualQuota", quote: "Sick Leave (SL): 10 days per year.", status: "inferred", confirmed: false },
        { path: "leaveTypes[SL].requiresDocumentAfterDays", quote: "A medical certificate is required for more than 2 days.", status: "confirmed", confirmed: true },
        { path: "holidayCalendars[Holidays 2026].holidays[2026-01-26]", quote: "Republic Day - 26 January 2026", status: "confirmed", confirmed: true }
      ])
    );
    // The real policy dry run: SL already exists here (an UPDATE), the calendar would be created, the empty settings sections change nothing.
    expect(res.body.preview.dryRun).toBe(true);
    expect(res.body.preview.rows.map((r: { subject: string; action: string }) => [r.subject, r.action])).toEqual([
      ["Leave type SL", "UPDATE"],
      ["Calendar Holidays 2026", "CREATE"],
      ["Attendance settings", "UNCHANGED"],
      ["Leave settings", "UNCHANGED"]
    ]);
    expect(draftChunk).toHaveBeenCalledWith({ text: DOC, part: 1, parts: 1, userId: "u-1" });
    noWrites();
  });

  it("audits counts only: no document text and no file name", async () => {
    await post(DOC, "quick", "acme-confidential-policy.txt").expect(200);
    expect(auditFn).toHaveBeenCalledTimes(1);
    const [actor, action, entity, entityId, meta] = auditFn.mock.calls[0];
    expect([actor, action, entity, entityId]).toEqual(["u-1", "attendance.policy_ai_drafted", "Workspace", "policy"]);
    expect(meta).toEqual({
      mode: "quick",
      fileType: "txt",
      bytes: Buffer.byteLength(DOC),
      chunks: 1,
      counts: expect.objectContaining({ leaveTypes: 1, holidayCalendars: 1, holidays: 1, notFound: 2, conflicts: 0, unreadParts: 0 })
    });
    const serialised = JSON.stringify(meta);
    for (const fragment of ["Sick Leave", "Republic", "acme-confidential", "medical certificate"]) expect(serialised).not.toContain(fragment);
  });

  it("reads a long document in parts, merges them and reports a conflict", async () => {
    const half = (text: string) => `${text}\n\n${"Filler paragraph about our culture. ".repeat(Math.ceil(POLICY_DRAFT_CHUNK_CHARS / 36 / 2))}`;
    const doc = `${half("Sick Leave (SL): 10 days per year.")}\n\n${half("Sick Leave (SL) is now 12 days per year.")}`;
    draftChunk
      .mockResolvedValueOnce({
        raw: { draft: { leaveTypes: [{ code: "SL", name: "Sick Leave", annualQuota: 10 }] }, sources: [{ path: "leaveTypes[SL].annualQuota", quote: "Sick Leave (SL): 10 days per year." }], notFound: ["Holidays"] },
        model: "m"
      })
      .mockResolvedValue({
        raw: { draft: { leaveTypes: [{ code: "SL", name: "Sick Leave", annualQuota: 12 }] }, sources: [{ path: "leaveTypes[SL].annualQuota", quote: "Sick Leave (SL) is now 12 days per year." }], notFound: [] },
        model: "m"
      });
    const res = await post(doc);
    expect(res.status).toBe(200);
    expect(res.body.chunks).toBeGreaterThan(1);
    expect(res.body.chunks).toBeLessThanOrEqual(4);
    expect(draftChunk.mock.calls.map((c) => c[0].part)).toEqual(Array.from({ length: res.body.chunks }, (_, i) => i + 1));
    expect(res.body.draft.leaveTypes[0].annualQuota).toBe(10);
    expect(res.body.conflicts).toEqual([
      {
        path: "leaveTypes[SL].annualQuota",
        values: [
          { value: 10, quote: "Sick Leave (SL): 10 days per year." },
          { value: 12, quote: "Sick Leave (SL) is now 12 days per year." }
        ]
      }
    ]);
    // Several parts: "Not found" comes from the merged draft, not from one part's own list.
    expect(res.body.notFound).toContain("Holiday list");
    expect(res.body.notFound).not.toContain("Holidays");
    noWrites();
  });

  it("refuses with 502 when no part could be read, and audits nothing", async () => {
    draftChunk.mockResolvedValue({ raw: null, model: "m" });
    const res = await post(DOC);
    expect(res.status).toBe(502);
    expect(auditFn).not.toHaveBeenCalled();
  });
  it("plan and AI gates answer before multer reads the upload", async () => {
    // A .doc is refused by multer's file filter (422). A 403 instead proves the gate ran first.
    Object.assign(entitlements, { hrPoliciesEnabled: false });
    const gated = await post(DOC, "quick", "policy.doc");
    expect(gated.status).toBe(403);
    expect(gated.body.message).toBe("HR policies are not included in this plan.");
    expect(aiReady).not.toHaveBeenCalled();

    Object.assign(entitlements, { hrPoliciesEnabled: true });
    aiReady.mockRejectedValue(new AppError(403, "AI features are disabled for this workspace."));
    const noAi = await post(DOC, "quick", "policy.doc");
    expect(noAi.status).toBe(403);
    expect(noAi.body.message).toBe("AI features are disabled for this workspace.");
    expect(draftChunk).not.toHaveBeenCalled();
    expect(auditFn).not.toHaveBeenCalled();
  });

  it("refuses extra form fields with a 422, not a 500", async () => {
    const r = request(app()).post("/t/policy/ai-draft").field("mode", "quick");
    for (const k of ["a", "b", "c", "d"]) r.field(k, "x");
    const res = await r.attach("file", Buffer.from(DOC, "utf8"), "policy.txt");
    expect(res.status).toBe(422);
    expect(draftChunk).not.toHaveBeenCalled();
  });

  it("fills colour, enabled and sortOrder for a NEW type only, so the preview can create it", async () => {
    const answer = structuredClone(ANSWER);
    answer.draft.leaveTypes.push({
      code: "CL",
      name: "Casual Leave",
      annualQuota: 12,
      accrual: "YEARLY_UPFRONT",
      carryForwardMax: 0,
      allowHalfDay: true,
      isPaid: true,
      requiresApproval: true,
      // Required (nullable) to create a type; a model's null means "not stated" and is dropped.
      requiresDocumentAfterDays: 3,
      allowNegative: false
    } as never);
    draftChunk.mockResolvedValue({ raw: answer, model: "m" });
    const res = await post(DOC, "quick");
    expect(res.status).toBe(200);
    const [sl, cl] = res.body.draft.leaveTypes;
    // SL exists (sortOrder 30): its colour, switch and place are not in the draft, so apply leaves them.
    expect(sl).toEqual({ code: "SL", name: "Sick Leave", annualQuota: 10, requiresDocumentAfterDays: 2 });
    expect(cl).toMatchObject({ code: "CL", colour: "primary", enabled: true, sortOrder: 40 });
    const rows = res.body.preview.rows.map((r: { subject: string; action: string; errors: string[] }) => [r.subject, r.action, r.errors]);
    expect(rows).toContainEqual(["Leave type SL", "UPDATE", []]);
    expect(rows).toContainEqual(["Leave type CL", "CREATE", []]);
    expect(res.body.warnings).toContainEqual(expect.stringContaining("New leave type(s) CL"));
    // Quick mode warns about inferred values too.
    expect(res.body.warnings).toContainEqual(expect.stringMatching(/value\(s\) were read from a sentence that does not state them outright/));
    noWrites();
  });

  it("applying a draft leaves an existing type's colour, switch and order alone (absent keys are not written)", async () => {
    writes.leaveTypeUpdate.mockResolvedValue({});
    const result = await transferPolicy("u-1", { format: "timesphere-hr-policy", version: 1, leaveTypes: [{ code: "SL", name: "Sick Leave", annualQuota: 12 }] }, false, true);
    expect(result.rows[0]).toMatchObject({ subject: "Leave type SL", action: "UPDATE", errors: [] });
    expect(writes.leaveTypeUpdate).toHaveBeenCalledTimes(1);
    const { data } = writes.leaveTypeUpdate.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(data.annualQuota).toBe(12);
    for (const key of ["colour", "enabled", "sortOrder", "accrual", "isPaid"]) expect(data[key]).toBeUndefined();
  });

  it("stops before the next AI call once the client has gone", async () => {
    const file = { buffer: Buffer.from(DOC, "utf8"), originalname: "policy.txt" };
    const gone = new AbortController();
    gone.abort();
    await expect(draftPolicyFromDocument({ id: "u-1", role: "SUPER_ADMIN" }, file, "quick", { signal: gone.signal })).rejects.toMatchObject({ statusCode: 499, message: CANCELLED_MESSAGE });
    expect(draftChunk).not.toHaveBeenCalled();

    // A long document: the client leaves during the first reading, so the second is never asked for.
    const half = `${"Filler paragraph about our culture. ".repeat(Math.ceil(POLICY_DRAFT_CHUNK_CHARS / 36 / 2))}`;
    const long = { buffer: Buffer.from(`${half}\n\n${half}\n\n${half}`, "utf8"), originalname: "policy.txt" };
    const leaving = new AbortController();
    draftChunk.mockImplementation(async () => {
      leaving.abort();
      return { raw: structuredClone(ANSWER), model: "m" };
    });
    await expect(draftPolicyFromDocument({ id: "u-1", role: "SUPER_ADMIN" }, long, "quick", { signal: leaving.signal })).rejects.toMatchObject({ statusCode: 499 });
    expect(draftChunk).toHaveBeenCalledTimes(1);
    expect(auditFn).not.toHaveBeenCalled();
  });
});
