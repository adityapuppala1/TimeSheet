/**
 * Storage phase B against a REAL control database: the one conditional UPDATE a hold takes is what stops
 * parallel uploads overshooting the limit, and only MySQL/MariaDB's row lock can prove that. Also the walk,
 * end to end over real directories, and the migration's column and table as Prisma sees them.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { holdWorkspaceStorage, recountWorkspaceStorage, type StorageHold } from "../../src/services/storage-quota.service.js";
import { runInTenant } from "../helpers/tenant-context.js";

const ORG = randomUUID();
const LIMIT_MB = 1;
const CHUNK = 100 * 1024;

/** One page of rows, then none: the keyset pager stops at the first empty page. */
const onePage = <T>(rows: T[]) => ({ findMany: async (args: { cursor?: unknown }) => (args.cursor ? [] : rows) });

/** The few reads the walk and the warnings make of a tenant database: one live timesheet attachment, `a.pdf`. */
const tenantClient = {
  // What Buddy Chat's files take, by their rows.
  $queryRaw: async () => [{ held: 200 }],
  attachment: onePage([{ id: "att-1", url: `/uploads/${ORG}/a.pdf`, storageKey: `${ORG}/a.pdf` }]),
  ticketAttachment: onePage([]),
  leaveRequest: onePage([]),
  requirementsDocument: onePage([]),
  user: { findMany: async () => [] },
  workspaceBranding: { findFirst: async () => null }
};
const inOrg = <T>(fn: () => Promise<T>) => runInTenant(tenantClient as never, fn, ORG, `storage-${ORG.slice(0, 8)}`);

let root: string;

beforeAll(async () => {
  await controlPrisma.organization.create({
    data: { id: ORG, name: "Storage Quota Test Org", slug: `storage-${ORG.slice(0, 8)}`, status: "ACTIVE", planTier: "TEAM", featureOverrides: { storageLimitMb: LIMIT_MB } }
  });
  root = await fs.mkdtemp(path.join(os.tmpdir(), "storage-quota-"));
});

afterAll(async () => {
  await controlPrisma.organization.delete({ where: { id: ORG } }).catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true });
});

describe("storage holds on a real control database", () => {
  it("lets twenty parallel uploads take no more than the limit", async () => {
    await controlPrisma.orgStorageUsage.create({ data: { organizationId: ORG, usedBytes: 0, scannedAt: new Date() } });
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => inOrg(() => holdWorkspaceStorage(CHUNK))));
    const held = results.filter((r): r is PromiseFulfilledResult<StorageHold> => r.status === "fulfilled");
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(held).toHaveLength(Math.floor((LIMIT_MB * 1024 * 1024) / CHUNK));
    for (const r of refused) expect(r.reason).toMatchObject({ code: "STORAGE_LIMIT_REACHED" });
    const row = await controlPrisma.orgStorageUsage.findUniqueOrThrow({ where: { organizationId: ORG } });
    expect(row.usedBytes).toBe(held.length * CHUNK);
    expect(row.usedBytes).toBeLessThanOrEqual(LIMIT_MB * 1024 * 1024);
    expect(row.warnedLevel).toBe(95);

    await Promise.all(held.map((h) => h.value.release()));
    expect((await controlPrisma.orgStorageUsage.findUniqueOrThrow({ where: { organizationId: ORG } })).usedBytes).toBe(0);
  });

  it("recounts from the workspace's own directories only, counts only files a live row names, and re-arms the warning", async () => {
    const trees = {
      documents: [path.join(root, "documents")],
      avatars: path.join(root, "avatars"),
      branding: path.join(root, "branding"),
      hr: path.join(root, "hr"),
      face: path.join(root, "face"),
      staging: path.join(root, "incoming")
    };
    await fs.mkdir(path.join(trees.documents[0], ORG), { recursive: true });
    await fs.mkdir(path.join(trees.documents[0], randomUUID()), { recursive: true });
    await fs.mkdir(path.join(trees.hr, ORG), { recursive: true });
    await fs.writeFile(path.join(trees.documents[0], ORG, "a.pdf"), Buffer.alloc(3000));
    // A deleted attachment's file, or one left by a multi-file upload that failed: on disk, named by no row.
    await fs.writeFile(path.join(trees.documents[0], ORG, "orphan.pdf"), Buffer.alloc(7000));
    await fs.writeFile(path.join(trees.hr, ORG, "doc.bin"), Buffer.alloc(500));

    const usage = await inOrg(() => recountWorkspaceStorage(trees));
    expect(usage.breakdown).toEqual({ attachments: 3000, hrDocuments: 500, avatars: 0, logo: 0, buddyFiles: 1024 * 1024 });
    // Counted to the byte, and shown in whole megabytes.
    expect(usage.usedBytes).toBe(1024 * 1024);
    expect(usage.limitBytes).toBe(LIMIT_MB * 1024 * 1024);
    const row = await controlPrisma.orgStorageUsage.findUniqueOrThrow({ where: { organizationId: ORG } });
    expect(row.warnedLevel).toBe(0);
    expect(row.usedBytes).toBe(3700);

    // The walk's write is conditional on scannedAt (another replica's walk wins); on a real database that
    // must still match a never-counted row (scannedAt IS NULL) and a counted one (an exact DATETIME(3)).
    await controlPrisma.orgStorageUsage.delete({ where: { organizationId: ORG } });
    const first = await inOrg(() => recountWorkspaceStorage(trees));
    expect(first.usedBytes).toBe(1024 * 1024);
    expect(first.countedAt).not.toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await inOrg(() => recountWorkspaceStorage(trees));
    expect(second.usedBytes).toBe(1024 * 1024);
    expect(new Date(second.countedAt!).getTime()).toBeGreaterThan(new Date(first.countedAt!).getTime());
  });
});
