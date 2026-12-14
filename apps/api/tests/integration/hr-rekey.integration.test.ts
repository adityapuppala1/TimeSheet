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
 * Keys are throwaways generated for this run; the rings are passed explicitly.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseHrKeyRing, type HrKeyRing } from "../../src/config/hr-key-ring.js";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { decryptHrField, encryptHrField } = await import("../../src/utils/hr-crypto.js");
const { rekeyHrData } = await import("../../src/services/hr-rekey.service.js");

const ORG = "org-hr-rekey-integration";
const K1 = randomBytes(32).toString("hex");
const K2 = randomBytes(32).toString("hex");
const ring = (raw: string): HrKeyRing => parseHrKeyRing(raw)!;
const RING_1 = ring(`v1:${K1}`);
const RING_12 = ring(`v1:${K1},v2:${K2}`);
const RING_2_ONLY = ring(`v2:${K2}`);
const aadFor = (id: string, field: "payload" | "before") => ({ orgId: ORG, entity: "HrChangeRequest", id, field });

let tenant: PrismaClient;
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
  await insert(RING_1, true);
  await insert(RING_1, true);
  await insert(RING_1, false);
  await insert(RING_12, true); // already on v2
});

afterAll(async () => {
  if (tenant) {
    await tenant.hrChangeRequest.deleteMany({});
    await tenant.$disconnect();
  }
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
});
