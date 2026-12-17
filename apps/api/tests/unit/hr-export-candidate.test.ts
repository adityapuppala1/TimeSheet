/**
 * HRMS gap fix C3 (2026-12-16): the candidate export. A candidate (pre-joiner) has no login and TimeSphere never emails one, so
 * their right of access is answered by HR: GET /api/hr/exports/candidates/:preJoinerId, hr:view AND hr:manage (the person
 * export's gate), the export limiter's bucket, JSON or PDF, masked by the same rules as the person export, audited as
 * hr.data_exported { preJoinerId, edition: "candidate", format }, and handed over by HR (nothing is sent to anyone).
 *
 * Against the in-memory tenant of tests/helpers/hr-change-world.ts. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, matchWhere, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const off = { core: false, documents: false, onboarding: false, offboarding: false, payroll: false };
  return {
    assertHrmsModuleEnabled: vi.fn(async () => {
      throw new Error("the export must not read the HRMS switches (D1)");
    }),
    getHrmsStatus: vi.fn(async () => ({ entitled: off, enabled: off, documentStorageMb: 0 })),
    isHrmsModuleOn: vi.fn(async () => false),
    getHrmsSettings: vi.fn(async () => ({ checkerFallbackToSuperAdmin: false }))
  };
});
const sendMail = vi.hoisted(() => vi.fn(async () => ({ ok: true, status: "SENT" })));
vi.mock("../../src/services/mail.service.js", () => ({ sendMail }));
const dispatchNotification = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../src/services/notify.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/notify.service.js")>()),
  dispatchNotification
}));

await import("../../src/services/hr-change/handlers/index.js");
const svc = await import("../../src/services/hr-export/candidate-export.js");
const { renderHrExportPdf } = await import("../../src/services/hr-export/export-pdf.js");
const { HR_SUBJECT_INVENTORY } = await import("../../src/services/hr-retention/subject-inventory.js");

const ORG = "9b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";
const NOW = new Date("2026-12-15T06:00:00Z");
const PJ = "c3000000-0000-4000-8000-000000000001";
const JOINED_PJ = "c3000000-0000-4000-8000-000000000002";
const OTHER_PJ = "c3000000-0000-4000-8000-000000000003";
const T_PAN = "b6000000-0000-4000-8000-000000000001";
const T_MED = "b6000000-0000-4000-8000-000000000002";

let world: HrChangeWorld;
let client: Record<string, any>;

const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const HAL = () => actor("hal", permissionsOf("HR"));
const HOPE = () => actor("hope", ["hr:view", "hr:manage"]);
const day = (d: string) => new Date(`${d}T00:00:00.000Z`);

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** The world's audit reads, with the JSON-path comparisons the visibility filter uses. */
function auditMatch(row: Record<string, any>, where: Record<string, any> | undefined): boolean {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === "AND" || key === "NOT") {
      const all = [cond].flat() as Record<string, any>[];
      const hit = key === "AND" ? all.every((w) => auditMatch(row, w)) : !all.some((w) => auditMatch(row, w));
      if (!hit) return false;
      continue;
    }
    if (key === "OR") {
      if (!(cond as Record<string, any>[]).some((w) => auditMatch(row, w))) return false;
      continue;
    }
    if (key === "metadata" && cond && typeof cond === "object" && "path" in cond) {
      const value = row.metadata?.[String(cond.path).replace(/^\$\./, "")];
      if (value === undefined || value !== cond.equals) return false;
      continue;
    }
    if (!matchWhere(world, "auditLog", row, { [key]: cond })) return false;
  }
  return true;
}

let auditSeq = 0;
function auditRow(action: string, entity: string, entityId: string | null, metadata: Record<string, unknown> | null, actorId: string | null) {
  auditSeq += 1;
  world.auditLog.push({ id: `audit-${String(auditSeq).padStart(3, "0")}`, action, entity, entityId, metadata, actorId, ipAddress: null, createdAt: new Date(Date.UTC(2026, 10, 1, 0, auditSeq)) });
}

function preJoiner(id: string, over: Record<string, unknown> = {}) {
  world.hrPreJoiner.push({
    id,
    name: "Kiran Test",
    personalEmail: "kiran.personal@example.test",
    phone: "+91 90000 11111",
    plannedJoinDate: day("2027-01-04"),
    designation: "Analyst",
    department: "Finance",
    managerId: "ravi",
    siteId: "site-1",
    employmentType: "FULL_TIME",
    status: "ACCEPTED",
    userId: null,
    acceptedAt: day("2026-12-01"),
    joinedAt: null,
    withdrawnAt: null,
    withdrawReason: null,
    createdById: "hal",
    updatedById: null,
    convertedById: null,
    createdAt: day("2026-11-20"),
    updatedAt: day("2026-12-01"),
    erasedAt: null,
    ...over
  });
}

function doc(id: string, typeId: string, preJoinerId: string, over: Record<string, unknown> = {}) {
  world.hrDocument.push({
    id,
    userId: null,
    preJoinerId,
    typeId,
    fileName: `${id}.pdf`,
    mime: "application/pdf",
    sizeBytes: 10,
    sha256: "f".repeat(64),
    storageKey: `k/${id}`,
    dataKeyEnc: "cipher",
    status: "PENDING",
    rejectReason: null,
    expiresOn: null,
    expiryRemindedDays: null,
    uploadedById: "hal",
    decidedById: null,
    decidedAt: null,
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    createdAt: day("2026-12-02"),
    updatedAt: day("2026-12-02"),
    ...over
  });
}

beforeEach(() => {
  auditSeq = 0;
  sendMail.mockClear();
  dispatchNotification.mockClear();
  world = emptyHrWorld();
  seedHrRoles(world);
  const w = hrWorldClient(world);
  client = w.client;
  client.auditLog.findMany = async (args: { where?: any; take?: number } = {}) =>
    world.auditLog
      .filter((r) => auditMatch(r, args.where))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, args.take ?? 1e9)
      .map((r) => ({ action: r.action, actorId: r.actorId ?? null, createdAt: r.createdAt }));
  addHrUser(world, { id: "ravi", role: "MANAGER", name: "Ravi Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  world.hrDocumentType.push(
    { id: T_PAN, code: null, name: "PAN card copy", category: "OTHER", sensitive: false, retentionYearsAfterExit: 3, archivedAt: null, createdAt: day("2016-01-01"), updatedAt: day("2016-01-01") },
    { id: T_MED, code: null, name: "Medical certificate", category: "MEDICAL", sensitive: true, retentionYearsAfterExit: 3, archivedAt: null, createdAt: day("2016-01-01"), updatedAt: day("2016-01-01") }
  );
  preJoiner(PJ);
  preJoiner(JOINED_PJ, { name: "Asha Test", status: "JOINED", userId: "asha", joinedAt: day("2026-10-01") });
  preJoiner(OTHER_PJ, { name: "Other Test", personalEmail: "other@example.test" });
  doc("doc-pan", T_PAN, PJ);
  doc("doc-med", T_MED, PJ);
  doc("doc-gone", T_PAN, PJ, { purgedAt: day("2026-12-10") });
  doc("doc-other", T_PAN, OTHER_PJ);
  world.hrChecklistRun.push({
    id: "run-1",
    templateId: "tpl",
    templateVersion: 1,
    templateName: "Joining",
    kind: "ONBOARDING",
    subjectUserId: null,
    preJoinerId: PJ,
    payrollMonth: null,
    anchorDate: day("2027-01-04"),
    status: "OPEN",
    openKey: null,
    startedById: "hal",
    cancelledById: null,
    cancelReason: null,
    completedAt: null,
    cancelledAt: null,
    createdAt: day("2026-12-01"),
    updatedAt: day("2026-12-01")
  });
  world.hrChecklistTask.push({
    id: "task-1",
    runId: "run-1",
    title: "Send the offer pack",
    description: null,
    ownerRole: "HR",
    assigneeId: "hal",
    assigneeSource: "ROLE",
    offsetDays: -7,
    dueDate: day("2026-12-28"),
    required: true,
    requiresDocumentTypeId: null,
    sortOrder: 0,
    status: "OPEN",
    note: "Called them",
    doneById: null,
    doneAt: null,
    lastRemindedOn: null,
    createdAt: day("2026-12-01"),
    updatedAt: day("2026-12-01")
  });
  auditRow("hr.pre_joiner_created", "HrPreJoiner", PJ, { preJoinerId: PJ }, "hal");
  auditRow("hr.pre_joiner_accepted", "HrPreJoiner", PJ, { preJoinerId: PJ }, "hal");
  auditRow("hr.pre_joiner_created", "HrPreJoiner", OTHER_PJ, { preJoinerId: OTHER_PJ }, "hal");
});

const build = (viewer = HAL(), id = PJ) => run(() => svc.buildHrCandidateExport(id, viewer, NOW));
const sectionOf = (data: Awaited<ReturnType<typeof build>>, key: string) => data.sections.find((s) => s.key === key)!;

describe("the candidate export (C3)", () => {
  it("one candidate's record, documents (never the bytes), joining checklist and HR history, in a fixed order", async () => {
    const data = await build();
    expect(data.edition).toBe("hr");
    expect(data.sections.map((s) => s.key)).toEqual(["about", "candidate", "documents", "checklists", "checklistTasks", "history"]);
    expect(sectionOf(data, "about").note).toBe("Prepared by HR on 15 Dec 2026 on the candidate's request. Read it before handing it over: TimeSphere never sends it to the candidate.");
    expect(sectionOf(data, "candidate").rows).toEqual([
      expect.objectContaining({ name: "Kiran Test", personalEmail: "kiran.personal@example.test", phone: "+91 90000 11111", manager: "Ravi Test", status: "Offer accepted", plannedJoinDate: "2027-01-04" })
    ]);
    // HAL holds hr:documents:sensitive: both live documents; the purged one and another candidate's never.
    expect(sectionOf(data, "documents").rows.map((r) => r.fileName)).toEqual(["doc-pan.pdf", "doc-med.pdf"]);
    expect(sectionOf(data, "checklistTasks").rows).toEqual([expect.objectContaining({ title: "Send the offer pack", note: "Called them", checklist: "Joining" })]);
    expect(sectionOf(data, "history").rows.map((r) => r.action)).toEqual(["Pre joiner accepted", "Pre joiner created"]);
    expect(JSON.stringify(data)).not.toMatch(/Other Test|other@example|cipher|k\/doc|f{64}/);
  });

  it("every row's keys are the inventory's exportHr columns (plus the declared derived keys), as the person export's", async () => {
    const data = await build();
    const expected = (model: string) => HR_SUBJECT_INVENTORY.filter((c) => c.model === model && c.exportHr).map((c) => (c.column.endsWith("Id") ? c.column.slice(0, -2) : c.column));
    expect(Object.keys(sectionOf(data, "candidate").rows[0])).toEqual(expected("HrPreJoiner"));
    expect(Object.keys(sectionOf(data, "documents").rows[0])).toEqual(expected("HrDocument"));
    expect(Object.keys(sectionOf(data, "checklistTasks").rows[0])).toEqual([...expected("HrChecklistTask"), "checklist"]);
  });

  it("restricted documents only with hr:documents:sensitive; otherwise a count line", async () => {
    const data = await build(HOPE());
    expect(sectionOf(data, "documents").rows.map((r) => r.fileName)).toEqual(["doc-pan.pdf"]);
    expect(sectionOf(data, "documents").note).toBe("1 restricted documents are not listed: that needs restricted-documents access.");
  });

  it("the file: JSON or PDF, named candidate-record-<day>, audited hr.data_exported { preJoinerId, edition, format }, nobody mailed", async () => {
    const json = await run(() => svc.exportCandidateHrData(HAL(), PJ, "json", NOW));
    expect(json.fileName).toBe("candidate-record-2026-12-15.json");
    expect(JSON.parse(json.body.toString("utf8")).sections[0].key).toBe("about");
    const pdf = await run(() => svc.exportCandidateHrData(HAL(), PJ, "pdf", NOW));
    expect([pdf.fileName, pdf.contentType, pdf.body.subarray(0, 4).toString()]).toEqual(["candidate-record-2026-12-15.pdf", "application/pdf", "%PDF"]);
    const rows = world.auditLog.filter((a) => a.action === "hr.data_exported");
    expect(rows.map((a) => ({ actorId: a.actorId, entity: a.entity, entityId: a.entityId, metadata: a.metadata, ip: a.ipAddress }))).toEqual([
      { actorId: "hal", entity: "HrPreJoiner", entityId: PJ, metadata: { preJoinerId: PJ, edition: "candidate", format: "json" }, ip: "10.0.0.9" },
      { actorId: "hal", entity: "HrPreJoiner", entityId: PJ, metadata: { preJoinerId: PJ, edition: "candidate", format: "pdf" }, ip: "10.0.0.9" }
    ]);
    expect(sendMail).not.toHaveBeenCalled();
    expect(dispatchNotification).not.toHaveBeenCalled();
  });

  it("refuses: a caller without hr:view and hr:manage (403), a bad format (422), an unknown candidate (404), a joined one (409: use the person's export)", async () => {
    expect((await refusedWith(run(() => svc.exportCandidateHrData(actor("v", ["hr:view"]), PJ, "json", NOW)))).statusCode).toBe(403);
    expect((await refusedWith(run(() => svc.exportCandidateHrData(actor("m", ["hr:manage"]), PJ, "json", NOW)))).statusCode).toBe(403);
    expect((await refusedWith(run(() => svc.exportCandidateHrData(HAL(), PJ, "csv", NOW)))).code).toBe("HR_EXPORT_INVALID");
    for (const id of ["nope", "x".repeat(200)]) {
      const r = await refusedWith(run(() => svc.exportCandidateHrData(HAL(), id, "json", NOW)));
      expect([r.statusCode, r.code]).toEqual([404, "HR_PRE_JOINER_NOT_FOUND"]);
    }
    const joined = await refusedWith(run(() => svc.exportCandidateHrData(HAL(), JOINED_PJ, "json", NOW)));
    expect([joined.statusCode, joined.code]).toEqual([409, "HR_EXPORT_USE_PERSON"]);
    expect(world.auditLog.filter((a) => a.action === "hr.data_exported")).toEqual([]);
  });

  it("the PDF has the same section titles in the same order as the JSON", async () => {
    const data = await build();
    const source = (await renderHrExportPdf(data, { compress: false })).toString("latin1");
    // Each "TJ" operator ends a run of hex strings (the hr-export.test.ts reader).
    const text = source
      .split("TJ")
      .slice(0, -1)
      .map((chunk) => chunk.slice(chunk.lastIndexOf("[") + 1, chunk.lastIndexOf("]")))
      .map((operand) => [...operand.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1], "hex").toString("latin1")).join(""))
      .join("\n");
    let from = 0;
    for (const s of data.sections) {
      const at = text.indexOf(s.title, from);
      expect(at, s.title).toBeGreaterThanOrEqual(from);
      from = at + s.title.length;
    }
    expect(text).toContain("Kiran Test");
  });
});
