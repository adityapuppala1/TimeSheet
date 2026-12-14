/**
 * HRMS phase 3b (plan 3b Task 2; D12, D13, Review Focus 4): services/hr-documents/document-quota.ts
 * against the in-memory tenant of tests/helpers/hr-change-world.ts, through the REAL tenant context
 * (runInTenant). The HRMS status is mocked with mutable switches and a mutable quota.
 *
 * Invented people and metadata-only rows (no files): the quota reads sizes, never bytes.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HR_DOCUMENT_SELF_UPLOAD_CAP_MB } from "@timesheet/shared";
import { AppError } from "../../src/middleware/error.js";
import { addHrUser, emptyHrWorld, hrWorldClient, permissionsOf, seedHrRoles, type HrChangeWorld } from "../helpers/hr-change-world.js";
import { runInTenant } from "../helpers/tenant-context.js";

const gate = vi.hoisted(() => ({ docsOn: true, quotaMb: 1 }));

vi.mock("../../src/services/hrms-settings.service.js", async () => {
  const { AppError: Err } = await import("../../src/middleware/error.js");
  const status = () => ({
    entitled: { core: true, documents: true, onboarding: false, offboarding: false, payroll: false },
    enabled: { core: true, documents: gate.docsOn, onboarding: false, offboarding: false, payroll: false },
    documentStorageMb: gate.quotaMb
  });
  return {
    assertHrmsModuleEnabled: vi.fn(async (module: string) => {
      if (module === "documents" && !gate.docsOn) throw new Err(403, "HR documents is switched off for this workspace.", { code: "HRMS_MODULE_OFF" });
      return status();
    }),
    getHrmsStatus: vi.fn(async () => status()),
    isHrmsModuleOn: vi.fn(async (module: "core" | "documents") => status().enabled[module])
  };
});

const quota = await import("../../src/services/hr-documents/document-quota.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const MB = 1024 * 1024;
const T_DEGREE = "a1000000-0000-4000-8000-000000000002";

let world: HrChangeWorld;
let client: Record<string, any>;
let logged: string[];

const actor = (id: string, permissions: string[]) => ({ id, role: "X", permissions, ip: "10.0.0.9" });
const EMPLOYEE = () => actor("asha", permissionsOf("EMPLOYEE"));
const HR = () => actor("hal", permissionsOf("HR"));
const HR_VIEW_ONLY = () => actor("hope", ["hr:view"]);
const ADMIN = () => actor("adam", permissionsOf("ADMIN"));
const run = <T>(fn: () => Promise<T>) => runInTenant(client as never, fn, ORG);
/** The world client as the quota helpers receive it (a transaction client or the tenant proxy). */
const db = () => client as never;

async function refusedWith(p: Promise<unknown>): Promise<AppError> {
  const error = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(error, "expected a refusal").toBeInstanceOf(AppError);
  return error as AppError;
}

/** A metadata-only row: only its size, owner, uploader and lifecycle matter here. */
function addDoc(sizeBytes: number, over: Record<string, unknown> = {}) {
  const id = randomUUID();
  world.hrDocument.push({
    id,
    userId: "asha",
    preJoinerId: null,
    typeId: T_DEGREE,
    fileName: "test-2026-12-14.pdf",
    mime: "application/pdf",
    sizeBytes,
    sha256: "0".repeat(64),
    storageKey: "not-a-real-key",
    dataKeyEnc: "not-a-real-wrapped-key",
    status: "PENDING",
    rejectReason: null,
    expiresOn: null,
    expiryRemindedDays: null,
    uploadedById: "asha",
    decidedById: null,
    decidedAt: null,
    deletedAt: null,
    deletedById: null,
    purgedAt: null,
    purgedById: null,
    createdAt: new Date("2026-12-10T00:00:00Z"),
    updatedAt: new Date("2026-12-10T00:00:00Z"),
    ...over
  });
  return id;
}

beforeEach(() => {
  gate.docsOn = true;
  gate.quotaMb = 1;
  world = emptyHrWorld();
  seedHrRoles(world);
  ({ client } = hrWorldClient(world));
  addHrUser(world, { id: "asha", role: "EMPLOYEE", name: "Asha Test" });
  addHrUser(world, { id: "hal", role: "HR", name: "Hal Test" });
  addHrUser(world, { id: "hope", role: "HR", name: "Hope Test" });
  addHrUser(world, { id: "adam", role: "ADMIN", name: "Adam Test" });
  logged = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hrDocumentUsageBytes and hrSelfUploadBytes", () => {
  it("usage sums un-purged rows, deleted and owner-less policy files included, purged excluded", async () => {
    expect(await run(() => quota.hrDocumentUsageBytes(db()))).toBe(0);
    addDoc(100);
    addDoc(20, { deletedAt: new Date(), deletedById: "asha" });
    // A 3b policy file: no owner, uploaded by HR.
    addDoc(3, { userId: null, uploadedById: "hal", status: "NOT_REQUIRED" });
    // Another person's document counts toward the WORKSPACE.
    addDoc(4000, { userId: "hope", uploadedById: "hope" });
    addDoc(500_000, { purgedAt: new Date(), deletedAt: new Date(), dataKeyEnc: null, sha256: null });
    expect(await run(() => quota.hrDocumentUsageBytes(db()))).toBe(100 + 20 + 3 + 4000);
  });

  it("the self cap counts the person's own uploads to their own record, deleted included, and ignores HR's uploads to them", async () => {
    addDoc(100);
    addDoc(20, { deletedAt: new Date(), deletedById: "asha" });
    // HR's upload to Asha's record: not hers.
    addDoc(7000, { uploadedById: "hal" });
    // Purged: the space is free again.
    addDoc(9000, { purgedAt: new Date(), deletedAt: new Date() });
    // Someone else's own upload.
    addDoc(300, { userId: "hope", uploadedById: "hope" });
    // A policy file HR uploaded: no owner, never anyone's own.
    addDoc(50, { userId: null, uploadedById: "hal" });
    expect(await run(() => quota.hrSelfUploadBytes(db(), "asha"))).toBe(120);
    expect(await run(() => quota.hrSelfUploadBytes(db(), "hal"))).toBe(0);
    expect(await run(() => quota.hrSelfUploadBytes(db(), "hope"))).toBe(300);
  });
});

describe("assertHrStorageRoom", () => {
  it("quota 0 is HR_STORAGE_NONE; exactly at the quota is allowed; one byte over is HR_STORAGE_FULL (Review Focus 4)", async () => {
    for (const quotaMb of [0, -1, Number.NaN]) {
      const none = await refusedWith(run(() => quota.assertHrStorageRoom(db(), quotaMb, 1, null)));
      expect([none.statusCode, none.code, none.message]).toEqual([409, "HR_STORAGE_NONE", "This workspace's plan includes no HR document storage."]);
    }
    addDoc(MB - 100, { userId: "hope", uploadedById: "hope" });
    // A deleted document still occupies the space (the message says so).
    addDoc(50, { userId: "hope", uploadedById: "hope", deletedAt: new Date() });
    await expect(run(() => quota.assertHrStorageRoom(db(), 1, 50, null))).resolves.toBeUndefined();
    await expect(run(() => quota.assertHrStorageRoom(db(), 1, 50, "asha"))).resolves.toBeUndefined();
    const full = await refusedWith(run(() => quota.assertHrStorageRoom(db(), 1, 51, null)));
    expect([full.statusCode, full.code, full.message]).toEqual([
      409,
      "HR_STORAGE_FULL",
      "This workspace has used all of its HR document storage. A deleted document frees space only once it is deleted for good. Ask an HR admin."
    ]);
    // A larger quota has room again; a purge frees the space.
    await expect(run(() => quota.assertHrStorageRoom(db(), 2, 51, null))).resolves.toBeUndefined();
    world.hrDocument[1].purgedAt = new Date();
    await expect(run(() => quota.assertHrStorageRoom(db(), 1, 100, null))).resolves.toBeUndefined();
  });

  it("the self cap refuses the person's own upload past 200 MB with HR_DOCUMENT_PERSON_CAP, never HR's upload for them", async () => {
    const cap = HR_DOCUMENT_SELF_UPLOAD_CAP_MB * MB;
    addDoc(cap - 10);
    // The workspace has plenty of room: only the person cap refuses.
    await expect(run(() => quota.assertHrStorageRoom(db(), 10_000, 10, "asha"))).resolves.toBeUndefined();
    const capped = await refusedWith(run(() => quota.assertHrStorageRoom(db(), 10_000, 11, "asha")));
    expect([capped.statusCode, capped.code, capped.message]).toEqual([
      409,
      "HR_DOCUMENT_PERSON_CAP",
      "You've reached the 200 MB limit for documents you upload yourself. Ask HR to delete old ones for good."
    ]);
    // HR uploading to the same record (selfUploaderId null) is judged on the workspace quota only.
    await expect(run(() => quota.assertHrStorageRoom(db(), 10_000, 11, null))).resolves.toBeUndefined();
    // A deleted own upload still counts: an upload-and-delete loop cannot get past the cap.
    world.hrDocument[0].deletedAt = new Date();
    expect((await refusedWith(run(() => quota.assertHrStorageRoom(db(), 10_000, 11, "asha")))).code).toBe("HR_DOCUMENT_PERSON_CAP");
    // The workspace quota is judged first: a full workspace is the workspace answer, never the person's.
    expect((await refusedWith(run(() => quota.assertHrStorageRoom(db(), 1, 11, "asha")))).code).toBe("HR_STORAGE_FULL");
  });

  it("no refusal message or log line contains a byte count for a named person", async () => {
    addDoc(HR_DOCUMENT_SELF_UPLOAD_CAP_MB * MB - 7);
    const refusals = [
      await refusedWith(run(() => quota.assertHrStorageRoom(db(), 0, 1, "asha"))),
      await refusedWith(run(() => quota.assertHrStorageRoom(db(), 1, 1, "asha"))),
      await refusedWith(run(() => quota.assertHrStorageRoom(db(), 10_000, 1234, "asha")))
    ];
    expect(refusals.map((e) => e.code)).toEqual(["HR_STORAGE_NONE", "HR_STORAGE_FULL", "HR_DOCUMENT_PERSON_CAP"]);
    const text = JSON.stringify({ messages: refusals.map((e) => e.message), details: refusals.map((e) => (e as { details?: unknown }).details ?? null), logged });
    const used = String(HR_DOCUMENT_SELF_UPLOAD_CAP_MB * MB - 7);
    for (const leak of [used, "1234", "asha", "Asha Test", "bytes"]) expect(text).not.toContain(leak);
    // The only number any message carries is the fixed cap.
    for (const e of refusals) expect(e.message.replace("200 MB", "")).not.toMatch(/\d/);
    expect(logged).toEqual([]);
  });
});

describe("getHrDocumentStorage", () => {
  it("getHrDocumentStorage needs hr:view and works with documents switched off", async () => {
    gate.quotaMb = 5;
    addDoc(1000);
    addDoc(24, { userId: null, uploadedById: "hal" });
    addDoc(9999, { purgedAt: new Date() });
    for (const who of [EMPLOYEE, ADMIN]) {
      const e = await refusedWith(run(() => quota.getHrDocumentStorage(who())));
      expect([e.statusCode, e.code]).toEqual([403, "HR_DOCUMENT_QUEUE_FORBIDDEN"]);
    }
    expect(await run(() => quota.getHrDocumentStorage(HR_VIEW_ONLY()))).toEqual({ usedBytes: 1024, quotaBytes: 5 * MB });
    // D8: an HR-side read, so it works after a downgrade; the plan's quota is then 0.
    gate.docsOn = false;
    gate.quotaMb = 0;
    expect(await run(() => quota.getHrDocumentStorage(HR()))).toEqual({ usedBytes: 1024, quotaBytes: 0 });
  });
});
