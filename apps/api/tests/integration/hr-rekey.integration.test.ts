/**
 * `hr:rekey` (services/hr-rekey.service.ts, plan 1b Task 8) against REAL MySQL/MariaDB: the
 * throwaway `<db>_test` tenant database that tests/setup/global-setup.integration.ts drops, creates
 * and migrates for every run, never a dev tenant's data.
 *
 * What only a real database can prove: the raw SQL itself (the information_schema probe, the
 * SUBSTRING_INDEX version count, keyset paging by id, and the compare-and-swap UPDATE with its
 * binary-collation comparison) runs on the real HrChangeRequest table, and a v1 request moved by
 * --apply decrypts under v2 alone (Review Focus 4). The unit tier (hr-rekey.test.ts) covers the
 * rules on an in-memory table.
 *
 * Phase 3a: a real HrDocument row and its file on a real disk (a temp directory). The re-key re-wraps
 * the row's data key and never touches the file: after v1 is removed the download path decrypts the
 * same bytes, and the file is byte-identical to before.
 *
 * Keys are throwaways generated for this run; the rings are passed explicitly, except to the document
 * read path, which takes the configured ring (getHrKeyRing, mocked here to a ring the test sets).
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseHrKeyRing, type HrKeyRing } from "../../src/config/hr-key-ring.js";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

/** The ring the document read path sees (readHrDocumentFile calls getHrKeyRing). */
const configuredRing = vi.hoisted(() => ({ current: null as null | HrKeyRing }));

vi.mock("../../src/utils/hr-crypto.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/utils/hr-crypto.js")>();
  return {
    ...real,
    getHrKeyRing: () => {
      if (!configuredRing.current) throw new Error("test: no configured HR key ring");
      return configuredRing.current;
    }
  };
});

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { decryptHrField, encryptHrField, hrBlindIndex, hrBlindIndexCandidates } = await import("../../src/utils/hr-crypto.js");
const { rekeyHrData } = await import("../../src/services/hr-rekey.service.js");
const { sealPayload } = await import("../../src/services/hr-change/envelope.js");
const { BANK_INDEX_PURPOSE, profileAad } = await import("../../src/services/hr-profile/profile-fields.js");
const { readSensitiveDisplay } = await import("../../src/services/hr-profile/profile.service.js");
const { hrDocumentAad, hrDocumentPath, hrDocumentStorageKey, readHrDocumentFile, setHrDocumentsDirForTests } = await import(
  "../../src/services/hr-documents/document-store.js"
);
const { encryptHrFile, newHrDataKey, wrapHrDataKey } = await import("../../src/utils/hr-crypto.js");

// A UUID: the document store keys files by "<orgId>/<documentId>.bin" and refuses any other org id shape.
const ORG = randomUUID();
const K1 = randomBytes(32).toString("hex");
const K2 = randomBytes(32).toString("hex");
const ring = (raw: string): HrKeyRing => parseHrKeyRing(raw)!;
const RING_1 = ring(`v1:${K1}`);
const RING_12 = ring(`v1:${K1},v2:${K2}`);
const RING_2_ONLY = ring(`v2:${K2}`);
const aadFor = (id: string, field: "payload" | "before") => ({ orgId: ORG, entity: "HrChangeRequest", id, field });

let tenant: PrismaClient;
let storeDir: string;
const seeded = new Map<string, { payload: string; before: string | null }>();
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-rekey-integration");
const payloadColumn = (report: Awaited<ReturnType<typeof rekeyHrData>>) => report.columns.find((c) => c.column === "payloadEnc")!;
const beforeColumn = (report: Awaited<ReturnType<typeof rekeyHrData>>) => report.columns.find((c) => c.column === "beforeEnc")!;

async function insert(keyRing: HrKeyRing, withBefore: boolean, payloadEnc?: string): Promise<string> {
  const id = randomUUID();
  const payload = `payload ${id}`;
  const before = withBefore ? `before ${id}` : null;
  await tenant.hrChangeRequest.create({
    data: {
      id,
      kind: "PROFILE_SENSITIVE",
      subjectUserId: "subject-not-a-user",
      field: "designation",
      fieldLabel: "Designation",
      payloadEnc: payloadEnc ?? encryptHrField(payload, aadFor(id, "payload"), keyRing),
      beforeEnc: before === null ? null : encryptHrField(before, aadFor(id, "before"), keyRing),
      payloadHash: "0".repeat(64),
      reason: "hr:rekey integration test",
      makerId: "maker-not-a-user",
      status: "REJECTED",
      expiresAt: new Date(Date.now() + 86_400_000)
    }
  });
  if (payloadEnc === undefined) seeded.set(id, { payload, before });
  return id;
}

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  // A guard against ever pointing this file at real data: the integration config derives a "_test" database.
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  // The re-key scans the whole table, so start from an empty one (another file's leftovers would be
  // under another org's AAD and fail here by design).
  await tenant.hrChangeRequest.deleteMany({});
  await tenant.employeeProfile.deleteMany({});
  await tenant.hrDocument.deleteMany({});
  storeDir = await fsp.mkdtemp(path.join(os.tmpdir(), "hr-rekey-docs-"));
  setHrDocumentsDirForTests(storeDir);
  await insert(RING_1, true);
  await insert(RING_1, true);
  await insert(RING_1, false);
  await insert(RING_12, true); // already on v2
});

afterAll(async () => {
  if (tenant) {
    await tenant.hrChangeRequest.deleteMany({});
    await tenant.employeeProfile.deleteMany({});
    await tenant.hrDocument.deleteMany({});
    await tenant.$disconnect();
  }
  setHrDocumentsDirForTests(null);
  configuredRing.current = null;
  if (storeDir) await fsp.rm(storeDir, { recursive: true, force: true });
});

describe("hr:rekey: real database", () => {
  it("a dry run counts rows by version and writes nothing", async () => {
    const before = await tenant.hrChangeRequest.findMany({ select: { id: true, payloadEnc: true, beforeEnc: true }, orderBy: { id: "asc" } });

    const report = await run(() => rekeyHrData({ apply: false, ring: RING_12 }));

    expect(report.refused).toBeNull();
    expect(payloadColumn(report)).toMatchObject({ tableMissing: false, byVersion: { v1: 3, v2: 1 }, toMove: 3, rewritten: 0 });
    expect(beforeColumn(report)).toMatchObject({ byVersion: { v1: 2, v2: 1 }, toMove: 2 });
    const after = await tenant.hrChangeRequest.findMany({ select: { id: true, payloadEnc: true, beforeEnc: true }, orderBy: { id: "asc" } });
    expect(after).toEqual(before);
  });

  it("--apply --verify moves every v1 value to v2, readable under v2 alone, in small pages (Review Focus 4)", async () => {
    const report = await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 1, ring: RING_12 }));

    expect(payloadColumn(report)).toMatchObject({ rewritten: 3, raced: 0, failed: 0, verified: 4, verifyFailed: 0 });
    expect(beforeColumn(report)).toMatchObject({ rewritten: 2, raced: 0, failed: 0, verified: 3, verifyFailed: 0 });
    const rows = await tenant.hrChangeRequest.findMany({ select: { id: true, payloadEnc: true, beforeEnc: true } });
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      const expected = seeded.get(row.id)!;
      expect(decryptHrField(row.payloadEnc, aadFor(row.id, "payload"), RING_2_ONLY)).toBe(expected.payload);
      if (expected.before === null) expect(row.beforeEnc).toBeNull();
      else expect(decryptHrField(row.beforeEnc!, aadFor(row.id, "before"), RING_2_ONLY)).toBe(expected.before);
    }
  });

  it("a second apply finds nothing to move", async () => {
    const report = await run(() => rekeyHrData({ apply: true, ring: RING_12 }));
    expect(payloadColumn(report)).toMatchObject({ byVersion: { v2: 4 }, toMove: 0, rewritten: 0 });
    expect(beforeColumn(report)).toMatchObject({ byVersion: { v2: 3 }, toMove: 0, rewritten: 0 });
  });

  it("refuses the workspace when a row is not on a version the ring has, writing nothing", async () => {
    const stray = await insert(RING_1, false, "not an hr ciphertext");
    const before = await tenant.hrChangeRequest.findMany({ select: { id: true, payloadEnc: true }, orderBy: { id: "asc" } });

    const report = await run(() => rekeyHrData({ apply: true, ring: RING_2_ONLY }));

    expect(report.refused).toMatchObject({ code: "HR_KEY_VERSION_UNKNOWN" });
    expect(payloadColumn(report)).toMatchObject({ byVersion: { v2: 4, malformed: 1 }, unknown: 1, rewritten: 0 });
    expect(await tenant.hrChangeRequest.findMany({ select: { id: true, payloadEnc: true }, orderBy: { id: "asc" } })).toEqual(before);
    await tenant.hrChangeRequest.delete({ where: { id: stray } });
  });

  it("rotates a real EmployeeProfile row: after apply and removing v1, the reveal decrypts and the index matches", async () => {
    // Invented, masked data only (plan 2 Global Constraints). The profile has no FK to User.
    const userId = randomUUID();
    const account = "000123456789";
    const aad = (field: "pan" | "uan" | "bankAccount") => profileAad(ORG, userId, field);
    await tenant.employeeProfile.create({
      data: {
        userId,
        panEnc: encryptHrField("ABCDE1234F", aad("pan"), RING_1),
        panLast4: "234F",
        uanEnc: encryptHrField("100200300400", aad("uan"), RING_1),
        uanLast4: "0400",
        bankAccountEnc: encryptHrField(account, aad("bankAccount"), RING_1),
        bankAccountLast4: "6789",
        bankAccountIdx: hrBlindIndex(BANK_INDEX_PURPOSE, account, ORG, RING_1),
        bankIfsc: "ABCD0123456",
        bankName: "Test Bank",
        accountHolderName: "Asha Test"
      }
    });
    // A PENDING bank request for the same account, sealed and indexed as the engine writes it.
    const requestId = randomUUID();
    const change = { field: "bank", value: { accountNumber: account, ifsc: "ABCD0123456", bankName: "Test Bank", accountHolderName: "Asha Test" } };
    const sealed = sealPayload(change, aadFor(requestId, "payload"), RING_1);
    await tenant.hrChangeRequest.create({
      data: {
        id: requestId,
        kind: "PROFILE_SENSITIVE",
        subjectUserId: userId,
        field: "bank",
        fieldLabel: "Bank account",
        payloadEnc: sealed.payloadEnc,
        payloadHash: sealed.payloadHash,
        matchIdx: hrBlindIndex(BANK_INDEX_PURPOSE, account, ORG, RING_1),
        reason: "hr:rekey integration test",
        makerId: userId,
        status: "PENDING",
        expiresAt: new Date(Date.now() + 86_400_000)
      }
    });
    const column = (report: Awaited<ReturnType<typeof rekeyHrData>>, table: string, name: string) => report.columns.find((c) => c.table === table && c.column === name)!;

    const report = await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 1, ring: RING_12 }));

    expect(report.refused).toBeNull();
    for (const name of ["panEnc", "uanEnc", "bankAccountEnc", "bankAccountIdx"]) {
      expect(column(report, "EmployeeProfile", name)).toMatchObject({ tableMissing: false, toMove: 1, rewritten: 1, raced: 0, failed: 0, verified: 1, verifyFailed: 0 });
    }
    expect(column(report, "HrChangeRequest", "matchIdx")).toMatchObject({ toMove: 1, rewritten: 1, raced: 0, failed: 0, verified: 1, verifyFailed: 0 });

    // v1 removed: the reveal path (readSensitiveDisplay, the row's own userId as the AAD id) decrypts.
    await run(async () => {
      expect(await readSensitiveDisplay(tenant, userId, "pan", RING_2_ONLY)).toBe("ABCDE1234F");
      expect(await readSensitiveDisplay(tenant, userId, "uan", RING_2_ONLY)).toBe("100200300400");
      expect(await readSensitiveDisplay(tenant, userId, "bank", RING_2_ONLY)).toBe("000123456789 · ABCD0123456 · Test Bank · Asha Test");
    });
    // ... and both indexes match a lookup over the remaining ring (the D10 flag and pending match).
    const candidates = hrBlindIndexCandidates(BANK_INDEX_PURPOSE, account, ORG, RING_2_ONLY);
    expect(await tenant.employeeProfile.count({ where: { bankAccountIdx: { in: candidates } } })).toBe(1);
    expect(await tenant.hrChangeRequest.count({ where: { matchIdx: { in: candidates }, status: "PENDING" } })).toBe(1);
    const request = await tenant.hrChangeRequest.findUniqueOrThrow({ where: { id: requestId }, select: { payloadHash: true } });
    expect(request.payloadHash).toBe(sealed.payloadHash);
  });

  it("rotates a real HrDocument: after apply and removing v1 the download returns the same bytes, and the file on disk is byte-identical to before", async () => {
    // An invented file, sealed exactly as writeHrDocumentFile seals it (its own data key, wrapped under v1),
    // plus a purged row whose wrapped key is already NULL (crypto-shredded): the re-key must skip it.
    const documentId = randomUUID();
    const purgedId = randomUUID();
    const plaintext = Buffer.from("%PDF-1.4\n% hr:rekey integration test file\n%%EOF\n");
    const storageKey = hrDocumentStorageKey(ORG, documentId);
    const file = await run(async () => hrDocumentPath(storageKey, documentId));
    const dek = newHrDataKey();
    const blob = encryptHrFile(plaintext, dek, hrDocumentAad(ORG, documentId, "file"));
    const dataKeyEnc = wrapHrDataKey(dek, hrDocumentAad(ORG, documentId, "dataKey"), RING_1);
    dek.fill(0);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, blob);
    const sha256 = createHash("sha256").update(plaintext).digest("hex");
    const common = { userId: randomUUID(), typeId: randomUUID(), fileName: "test-2026-12-14.pdf", mime: "application/pdf", sizeBytes: plaintext.length, uploadedById: randomUUID() };
    await tenant.hrDocument.create({ data: { ...common, id: documentId, sha256, storageKey, dataKeyEnc, status: "VERIFIED" } });
    await tenant.hrDocument.create({
      data: { ...common, id: purgedId, sha256: null, storageKey: null, dataKeyEnc: null, status: "VERIFIED", deletedAt: new Date(), purgedAt: new Date(), purgedById: randomUUID() }
    });
    const before = await fsp.readFile(file);

    const report = await run(() => rekeyHrData({ apply: true, verify: true, batchSize: 1, ring: RING_12 }));

    expect(report.refused).toBeNull();
    expect(report.columns.find((c) => c.table === "HrDocument" && c.column === "dataKeyEnc")).toMatchObject({
      tableMissing: false,
      byVersion: { v1: 1 },
      toMove: 1,
      rewritten: 1,
      raced: 0,
      failed: 0,
      verified: 1,
      verifyFailed: 0
    });
    const rows = await tenant.hrDocument.findMany({ where: { id: { in: [documentId, purgedId] } }, select: { id: true, dataKeyEnc: true, storageKey: true, sha256: true } });
    const live = rows.find((r) => r.id === documentId)!;
    expect(live.dataKeyEnc).not.toBe(dataKeyEnc);
    expect(rows.find((r) => r.id === purgedId)?.dataKeyEnc).toBeNull();
    // The file was never touched ...
    expect((await fsp.readFile(file)).equals(before)).toBe(true);
    // ... and with v1 removed, the download path opens it with the re-wrapped key.
    configuredRing.current = RING_2_ONLY;
    const read = await run(() => readHrDocumentFile({ id: live.id, storageKey: live.storageKey!, dataKeyEnc: live.dataKeyEnc!, sha256: live.sha256! }));
    expect(read.equals(plaintext)).toBe(true);
    // The old wrapped key does not open under v2 alone: the row really moved.
    await expect(run(() => readHrDocumentFile({ id: documentId, storageKey, dataKeyEnc, sha256 }))).rejects.toThrow();
  });
});
