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

/** Gap fix D1: the sweep's file removal is recorded, never run against a disk. */
const removedFiles = vi.hoisted(() => [] as Array<[string, string]>);
vi.mock("../../src/services/hr-documents/document-store.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/services/hr-documents/document-store.js")>();
  return {
    ...real,
    removeHrDocumentFile: vi.fn(async (storageKey: string, documentId: string) => {
      removedFiles.push([storageKey, documentId]);
    })
  };
});

const quota = await import("../../src/services/hr-documents/document-quota.js");

const ORG = "3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c";
const MB = 1024 * 1024;
const T_DEGREE = "a1000000-0000-4000-8000-000000000002";

let world: HrChangeWorld;
let client: Record<string, any>;
let raw: Array<{ sql: string; values: unknown[] }>;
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
  ({ client, raw } = hrWorldClient(world));
  removedFiles.length = 0;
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
    expect(await run(() => quota.getHrDocumentStorage(HR_VIEW_ONLY()))).toEqual({ usedBytes: MB, quotaBytes: 5 * MB });
    // D8: an HR-side read, so it works after a downgrade; the plan's quota is then 0.
    gate.docsOn = false;
    gate.quotaMb = 0;
    expect(await run(() => quota.getHrDocumentStorage(HR()))).toEqual({ usedBytes: MB, quotaBytes: 0 });
  });
});

describe("storage reservations (gap fix D1)", () => {
  const TTL = quota.HR_STORAGE_RESERVATION_TTL_MS;
  const reserve = (documentId: string, bytes: number, selfUploaderId: string | null = null, quotaMb = 1, now?: Date) =>
    run(() => quota.reserveHrStorage({ documentId, quotaMb, bytes, selfUploaderId }, now));

  it("a reservation counts until it is released: the second upload that would cross the quota is refused while the first is in flight", async () => {
    addDoc(MB - 100, { userId: "hope", uploadedById: "hope" });
    await reserve("doc-a", 60);
    expect(world.hrStorageReservation.map((r) => [r.id, r.bytes, r.selfUploaderId])).toEqual([["doc-a", 60, null]]);
    // 60 held + 50 > the 100 bytes left: refused with the workspace's answer, nothing reserved.
    const full = await refusedWith(reserve("doc-b", 50));
    expect([full.statusCode, full.code]).toEqual([409, "HR_STORAGE_FULL"]);
    expect(world.hrStorageReservation).toHaveLength(1);
    // The first upload fails: its release gives the room back.
    await run(() => quota.releaseHrStorageReservation("doc-a"));
    await reserve("doc-b", 50);
    expect(world.hrStorageReservation.map((r) => r.id)).toEqual(["doc-b"]);
  });

  it("the reservation is taken under the meter's row lock, in its own transaction", async () => {
    await reserve("doc-a", 10, null, 5);
    const locks = raw.filter((r) => r.sql.includes("HrStorageMeter"));
    expect(locks.some((r) => /SELECT .*`HrStorageMeter`.* FOR UPDATE/.test(r.sql))).toBe(true);
  });

  it("the quota's own refusals still come first: none and a plain full workspace refuse without a reservation", async () => {
    expect((await refusedWith(reserve("doc-a", 1, null, 0))).code).toBe("HR_STORAGE_NONE");
    addDoc(MB);
    expect((await refusedWith(reserve("doc-a", 1))).code).toBe("HR_STORAGE_FULL");
    expect(world.hrStorageReservation).toEqual([]);
  });

  it("the self cap counts the person's own reservations, never HR's for them", async () => {
    const cap = HR_DOCUMENT_SELF_UPLOAD_CAP_MB * MB;
    addDoc(cap - 30);
    await reserve("self-1", 20, "asha", 10_000);
    expect((await refusedWith(reserve("self-2", 20, "asha", 10_000))).code).toBe("HR_DOCUMENT_PERSON_CAP");
    // HR's reservation for Asha's record is judged on the workspace only.
    await reserve("hr-1", 20, null, 10_000);
    expect(world.hrStorageReservation.map((r) => r.id).sort()).toEqual(["hr-1", "self-1"]);
  });

  it("a reservation older than the TTL is dead: it no longer counts, and it cannot be consumed (409 HR_REQUEST_BUSY)", async () => {
    addDoc(MB - 100, { userId: "hope", uploadedById: "hope" });
    const now = new Date("2026-12-16T12:00:00Z");
    world.hrStorageReservation.push({ id: "crashed", bytes: 90, selfUploaderId: null, createdAt: new Date(now.getTime() - TTL - 1) });
    await reserve("doc-a", 100, null, 1, now);
    await run(() => client.$transaction((tx: never) => quota.consumeHrStorageReservation(tx, "doc-a", now)));
    expect(world.hrStorageReservation.map((r) => r.id)).toEqual(["crashed"]);
    const lost = await refusedWith(run(() => client.$transaction((tx: never) => quota.consumeHrStorageReservation(tx, "crashed", now))));
    expect([lost.statusCode, lost.code]).toEqual([409, "HR_REQUEST_BUSY"]);
    // Unknown is the same answer.
    expect((await refusedWith(run(() => client.$transaction((tx: never) => quota.consumeHrStorageReservation(tx, "never", now))))).code).toBe("HR_REQUEST_BUSY");
  });

  it("release never throws: a failing delete is logged by id and code only", async () => {
    client.hrStorageReservation.deleteMany = async () => {
      throw Object.assign(new Error("boom asha"), { code: "P1001" });
    };
    await expect(run(() => quota.releaseHrStorageReservation("doc-x"))).resolves.toBeUndefined();
    expect(logged.join("\n")).toContain("doc-x");
    expect(logged.join("\n")).toContain("P1001");
    expect(logged.join("\n")).not.toContain("boom");
  });

  it("the sweep deletes dead reservations, removes the file of one that never became a document, and keeps live ones and stored files", async () => {
    const now = new Date("2026-12-16T12:00:00Z");
    const old = new Date(now.getTime() - TTL - 1);
    const stored = addDoc(10);
    const orphan = randomUUID();
    world.hrStorageReservation.push(
      { id: orphan, bytes: 5, selfUploaderId: "asha", createdAt: old },
      // A dead reservation whose document is stored (a commit can never leave one, but the sweep must not touch its file).
      { id: stored, bytes: 10, selfUploaderId: null, createdAt: old },
      { id: "in-flight", bytes: 7, selfUploaderId: null, createdAt: new Date(now.getTime() - 1000) }
    );
    expect(await run(() => quota.sweepDeadHrStorageReservations(now))).toBe(2);
    expect(world.hrStorageReservation.map((r) => r.id)).toEqual(["in-flight"]);
    expect(removedFiles).toEqual([[`${ORG}/${orphan}.bin`, orphan]]);
    // A second run finds nothing.
    expect(await run(() => quota.sweepDeadHrStorageReservations(now))).toBe(0);
  });
});

describe("the dead-reservation sweep on the hr-change-expiry tick (gap fix D1)", () => {
  // The first import loads most of the server, which alone can take 10 seconds on a busy machine.
  it("runs after the purged-file sweep, logs a count only, and never throws", { timeout: 60_000 }, async () => {
    const fsp = await import("node:fs/promises");
    const path = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = await fsp.readFile(path.resolve(here, "../../src/workers/hr-change-expiry.worker.ts"), "utf8");
    const purged = src.indexOf("await sweepPurgedDocumentFiles();");
    const reservations = src.indexOf("await sweepDeadStorageReservations();");
    expect(purged).toBeGreaterThan(-1);
    expect(reservations).toBeGreaterThan(purged);

    const { sweepDeadStorageReservations } = await import("../../src/workers/hr-change-expiry.worker.js");
    world.hrStorageReservation.push({ id: randomUUID(), bytes: 1, selfUploaderId: "asha", createdAt: new Date("2020-01-01T00:00:00Z") });
    expect(await run(() => sweepDeadStorageReservations())).toBe(1);
    expect(logged.some((l) => /released 1 dead HR storage reservation/.test(l))).toBe(true);
    expect(logged.join("\n")).not.toContain("asha");
    client.hrStorageReservation.findMany = vi.fn(async () => {
      throw Object.assign(new Error("connection lost to /var/lib/secret"), { code: "P1017" });
    });
    logged = [];
    expect(await run(() => sweepDeadStorageReservations())).toBe(0);
    expect(logged.join("\n")).toContain("P1017");
    expect(logged.join("\n")).not.toContain("/var/lib/secret");
  });
});
