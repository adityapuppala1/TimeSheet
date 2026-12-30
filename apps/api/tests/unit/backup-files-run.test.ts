/**
 * Storage phase A, the run around the files archive:
 *
 *  - THE DUMP IS THE PRIMARY ARTEFACT. An archive that fails, or is over BACKUP_FILES_MAX_MB, leaves
 *    the run SUCCEEDED with `metadata.files` saying why, and the failure alert says the database is
 *    safe and the files are not.
 *  - RETENTION TREATS DUMP AND ARCHIVE AS ONE BACKUP. Pruning removes both; if the archive delete
 *    fails the run is left exactly as it was, so the next sweep retries, and `metadata.files`
 *    survives until the archive is gone.
 *  - A TEST RESTORE CHECKS THE FILES TOO, and a run with no archive passes saying files were not covered.
 */
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const control = {
  organization: { findUnique: vi.fn() },
  backupDestination: { findUnique: vi.fn() },
  backupRun: { create: vi.fn(), update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
  orgBackupPolicy: { update: vi.fn(), findUnique: vi.fn() },
  planTierLimit: { findUnique: vi.fn(async () => null) }
};
vi.mock("../../src/config/control-prisma.js", () => ({ controlPrisma: control }));
vi.mock("../../src/services/platform-audit.service.js", () => ({ platformAudit: vi.fn() }));
const sendPlatformTemplate = vi.fn(async () => ({ ok: true }));
vi.mock("../../src/services/platform-mail.service.js", () => ({ sendPlatformTemplate }));
vi.mock("../../src/utils/encryption.js", () => ({ decryptSecret: () => "mysql://u:p@127.0.0.1:3306/tenant_acme", encryptSecret: (s: string) => s }));

const adapter = { put: vi.fn(async () => ({ location: "x" })), remove: vi.fn(async () => undefined), download: vi.fn(), list: vi.fn(), test: vi.fn() };
vi.mock("../../src/services/backup-destination.service.js", () => ({ adapterFor: vi.fn(async () => adapter) }));

const backUpWorkspaceFiles = vi.fn();
vi.mock("../../src/services/backup-files.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/services/backup-files.service.js")>()),
  backUpWorkspaceFiles
}));

// mysqldump, faked: writes a few bytes and exits 0.
vi.mock("node:child_process", async () => {
  const { Readable, PassThrough } = await import("node:stream");
  return {
    spawn: vi.fn(() => {
      const child = Object.assign(new EventEmitter(), { stdout: Readable.from([Buffer.from("-- dump\n")]), stderr: new PassThrough(), kill: vi.fn() });
      child.stdout.on("end", () => setTimeout(() => child.emit("close", 0), 5));
      return child;
    })
  };
});

const { env } = await import("../../src/config/env.js");
const { runBackup, sweepRetention, verifyRunFiles } = await import("../../src/services/backup.service.js");
const { buildWorkspaceFilesArchive } = await import("../../src/services/backup-files.service.js");

const ORG = "0a0a0a0a-0000-4000-8000-00000000000a";
const policy = {
  id: "pol-1",
  frequency: "DAILY",
  hourUtc: 2,
  dayOfWeek: 0,
  alertEmails: "ops@acme.test",
  encryptedAlertWebhook: null,
  alertOnSuccess: false,
  alertOnFailure: true,
  destination: { id: "dest-1", name: "Acme S3", kind: "S3", organizationId: ORG }
};
const org = {
  id: ORG,
  slug: "acme",
  name: "Acme",
  planTier: "ENTERPRISE",
  trialTier: null,
  trialEndsAt: null,
  database: { databaseName: "tenant_acme", encryptedDsn: "enc" },
  backupPolicy: policy
};

beforeEach(() => {
  vi.clearAllMocks();
  env.BACKUP_INCLUDE_FILES = true;
  control.organization.findUnique.mockResolvedValue(org);
  control.backupRun.create.mockResolvedValue({ id: "run-1" });
  control.backupRun.update.mockImplementation(async ({ where }: { where: { id: string } }) => ({ id: where.id }));
  control.backupRun.updateMany.mockResolvedValue({ count: 1 });
  control.backupRun.findMany.mockResolvedValue([]);
  // No retention work in the runBackup cases.
  control.orgBackupPolicy.findUnique.mockResolvedValue(null);
});

/** The data of every backupRun.update that set metadata. */
const metadataWrites = () => [...control.backupRun.update.mock.calls, ...control.backupRun.updateMany.mock.calls].map(([args]) => (args as { data: { metadata?: unknown } }).data.metadata).filter(Boolean);
const lastFiles = () => (metadataWrites().at(-1) as { files: unknown }).files;

describe("runBackup with a files archive", () => {
  it("stays SUCCEEDED when the archive fails, records why, and the alert says the database is safe", async () => {
    backUpWorkspaceFiles.mockResolvedValue({ status: "FAILED", reason: "EACCES on the HR tree" });
    const result = await runBackup(ORG, { kind: "SCHEDULED", actorLabel: "scheduler" });

    expect(result.status).toBe("SUCCEEDED");
    expect(lastFiles()).toEqual({ status: "FAILED", reason: "EACCES on the HR tree" });
    expect(control.backupRun.update).not.toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: "FAILED" }) }));
    expect(sendPlatformTemplate).toHaveBeenCalledTimes(1);
    const [, { vars }] = sendPlatformTemplate.mock.calls[0] as unknown as [string, { vars: { outcome: string; detail: string } }];
    expect(vars.outcome).toBe("PARTIAL");
    expect(vars.detail).toMatch(/database .*safe/i);
    expect(vars.detail).toMatch(/files were NOT backed up/i);
    expect(vars.detail).toContain("EACCES on the HR tree");
  });

  it("stays SUCCEEDED when the archive is over the cap, and alerts the same way", async () => {
    backUpWorkspaceFiles.mockResolvedValue({ status: "TOO_LARGE", reason: "over the BACKUP_FILES_MAX_MB cap" });
    const result = await runBackup(ORG, { kind: "MANUAL", actorLabel: "ops@timesphere.app" });
    expect(result.status).toBe("SUCCEEDED");
    expect(lastFiles()).toMatchObject({ status: "TOO_LARGE" });
    expect(sendPlatformTemplate).toHaveBeenCalledTimes(1);
  });

  it("records the archive beside the dump on success and sends no failure alert", async () => {
    backUpWorkspaceFiles.mockResolvedValue({ status: "SUCCEEDED", objectKey: "acme/acme-x.files.tar.gz", bytes: 10, checksum: "c", count: 3, missing: 1 });
    const result = await runBackup(ORG, { kind: "SCHEDULED", actorLabel: "scheduler" });
    expect(result.status).toBe("SUCCEEDED");
    expect(lastFiles()).toMatchObject({ status: "SUCCEEDED", count: 3, missing: 1 });
    const call = backUpWorkspaceFiles.mock.calls[0][0] as { orgId: string; dumpObjectKey: string; maxBytes: number };
    expect(call.orgId).toBe(ORG);
    expect(call.dumpObjectKey).toMatch(/^acme\/acme-.*\.sql$/);
    expect(call.maxBytes).toBe(env.BACKUP_FILES_MAX_MB * 1_048_576);
    expect(sendPlatformTemplate).not.toHaveBeenCalled();
  });

  it("tells administrators when files of Buddy Chat were left out: in the run, and in an alert that says the rest is safe", async () => {
    const note = "Files of Buddy Chat were left out: with them the archive would be over BACKUP_FILES_MAX_MB.";
    backUpWorkspaceFiles.mockResolvedValue({ status: "SUCCEEDED", objectKey: "acme/acme-x.files.tar.gz", bytes: 10, checksum: "c", count: 3, missing: 0, note });
    const result = await runBackup(ORG, { kind: "SCHEDULED", actorLabel: "scheduler" });
    expect(result.status).toBe("SUCCEEDED");
    expect(lastFiles()).toMatchObject({ status: "SUCCEEDED", count: 3, note });
    expect(result.message).toContain("Files: 3 in 0.0 MB as acme/acme-x.files.tar.gz. Files of Buddy Chat were left out");
    expect(sendPlatformTemplate).toHaveBeenCalledTimes(1);
    const [, { vars }] = sendPlatformTemplate.mock.calls[0] as unknown as [string, { vars: { outcome: string; detail: string } }];
    expect(vars.outcome).toBe("PARTIAL");
    expect(vars.detail).toMatch(/database .*safe.*Files: 3 .*Files of Buddy Chat were left out/i);
  });

  it("sends that alert when it begins and not with every run, and again after a run that had room for them", async () => {
    const note = "Files of Buddy Chat were left out: with them the archive would be over BACKUP_FILES_MAX_MB.";
    const alerts = async (now: object, ...before: (object | null)[]) => {
      sendPlatformTemplate.mockClear();
      control.backupRun.findMany.mockResolvedValue(before.map((files) => ({ metadata: files && { by: "x", files } })));
      backUpWorkspaceFiles.mockResolvedValue(now);
      const { message } = await runBackup(ORG, { kind: "SCHEDULED", actorLabel: "scheduler" });
      if ("note" in now) expect(message).toContain(note);
      return sendPlatformTemplate.mock.calls.length;
    };
    const good = { status: "SUCCEEDED", objectKey: "k", bytes: 1, checksum: "c", count: 1, missing: 0 };
    const left = { ...good, note };
    const broken = { status: "FAILED", reason: "EACCES" };
    expect(await alerts(left, good, left)).toBe(1);
    expect(await alerts(left, left, good)).toBe(0);
    // A run without an archive in between, or one from before there were any, was not good.
    expect(await alerts(left, broken, null, left, good)).toBe(0);
    expect(await alerts(left, broken, good)).toBe(1);
    // An archive that failed is said every time.
    expect(await alerts(broken, broken, left)).toBe(1);
    // Somebody who asked for a mail after every good run still gets it, and it names what is missing.
    policy.alertOnSuccess = true;
    const mails = await alerts(left, left);
    policy.alertOnSuccess = false;
    expect(mails).toBe(1);
    const [, { vars }] = sendPlatformTemplate.mock.calls[0] as unknown as [string, { vars: object }];
    expect(vars).toMatchObject({ outcome: "SUCCEEDED", detail: expect.stringContaining(note) });
    control.backupRun.findMany.mockRejectedValue(new Error("the database is away"));
    backUpWorkspaceFiles.mockResolvedValue(left);
    sendPlatformTemplate.mockClear();
    await runBackup(ORG, { kind: "SCHEDULED", actorLabel: "scheduler" });
    expect(sendPlatformTemplate).toHaveBeenCalledTimes(1);
    expect(control.backupRun.findMany.mock.calls[0][0]).toMatchObject({ where: { organizationId: ORG, id: { not: "run-1" }, status: "SUCCEEDED" }, orderBy: { startedAt: "desc" } });
  });

  it("marks the run SUCCEEDED (files RUNNING) before building the archive, so a crash mid-archive is not a lost dump", async () => {
    backUpWorkspaceFiles.mockImplementation(async () => {
      expect(metadataWrites().at(-1)).toMatchObject({ files: { status: "RUNNING" } });
      return { status: "SUCCEEDED", objectKey: "k.files.tar.gz", bytes: 1, checksum: "c", count: 0, missing: 0 };
    });
    await runBackup(ORG, { kind: "SCHEDULED", actorLabel: "scheduler" });
    expect(backUpWorkspaceFiles).toHaveBeenCalled();
  });

  it("does not build an archive when BACKUP_INCLUDE_FILES is off", async () => {
    env.BACKUP_INCLUDE_FILES = false;
    await runBackup(ORG, { kind: "SCHEDULED", actorLabel: "scheduler" });
    expect(backUpWorkspaceFiles).not.toHaveBeenCalled();
    expect(lastFiles()).toMatchObject({ status: "SKIPPED" });
    expect(sendPlatformTemplate).not.toHaveBeenCalled();
  });
});

describe("sweepRetention with files archives", () => {
  const sweepPolicy = { id: "pol-1", destinationId: "dest-1", destination: policy.destination, retentionMode: "COUNT", keepCount: 1, keepDays: 30, gfsDaily: 7, gfsWeekly: 4, gfsMonthly: 12, gfsYearly: 3 };
  const newest = { id: "run-new", startedAt: new Date("2026-12-17T02:00:00Z"), objectKey: "acme/new.sql", metadata: { files: { status: "SUCCEEDED", objectKey: "acme/new.files.tar.gz" } } };
  const older = {
    id: "run-old",
    startedAt: new Date("2026-12-16T02:00:00Z"),
    objectKey: "acme/old.sql",
    metadata: { by: "scheduler", files: { status: "SUCCEEDED", objectKey: "acme/old.files.tar.gz", bytes: 5, checksum: "c", count: 2, missing: 0 } }
  };

  beforeEach(() => {
    control.orgBackupPolicy.findUnique.mockResolvedValue(sweepPolicy);
    control.backupRun.findMany.mockResolvedValue([newest, older]);
  });

  it("deletes the archive and the dump, then clears the row while keeping what the archive held", async () => {
    const result = await sweepRetention(ORG, "pol-1");
    expect(result).toMatchObject({ deleted: 1, failed: 0 });
    expect(adapter.remove.mock.calls.map(([key]) => key)).toEqual(["acme/old.files.tar.gz", "acme/old.sql"]);
    const pruned = control.backupRun.update.mock.calls.map(([a]) => a as { where: { id: string }; data: { objectKey?: unknown; metadata?: { files?: Record<string, unknown> } } }).find((a) => a.where.id === "run-old" && "objectKey" in a.data);
    expect(pruned?.data.objectKey).toBeNull();
    expect(pruned?.data.metadata?.files).toMatchObject({ status: "SUCCEEDED", objectKey: null, count: 2 });
  });

  it("leaves the run untouched for the next sweep when the archive delete fails, and keeps the dump", async () => {
    adapter.remove.mockRejectedValueOnce(new Error("Google refused to delete: 500"));
    const result = await sweepRetention(ORG, "pol-1");
    expect(result).toMatchObject({ deleted: 0, failed: 1 });
    expect(adapter.remove).toHaveBeenCalledTimes(1);
    expect(control.backupRun.update.mock.calls.some(([a]) => (a as { where: { id: string } }).where.id === "run-old" && "objectKey" in (a as { data: object }).data)).toBe(false);
  });

  it("also tries the derived archive key for a run whose archive never finished recording", async () => {
    control.backupRun.findMany.mockResolvedValue([newest, { ...older, metadata: { files: { status: "RUNNING" } } }]);
    await sweepRetention(ORG, "pol-1");
    expect(adapter.remove.mock.calls.map(([key]) => key)).toEqual(["acme/old.files.tar.gz", "acme/old.sql"]);
  });

  it("removes only the dump for a run from before files were backed up", async () => {
    control.backupRun.findMany.mockResolvedValue([newest, { ...older, metadata: { by: "scheduler" } }]);
    await sweepRetention(ORG, "pol-1");
    expect(adapter.remove.mock.calls.map(([key]) => key)).toEqual(["acme/old.sql"]);
  });
});

describe("verifyRunFiles — the test restore's files step", () => {
  const ORG_ID = ORG;

  it("passes a run with no archive and says the files were not covered", async () => {
    await expect(verifyRunFiles(adapter, { by: "x" }, "run-1")).resolves.toMatchObject({ covered: false, message: expect.stringMatching(/not covered/i) });
    await expect(verifyRunFiles(adapter, { files: { status: "TOO_LARGE", reason: "r" } }, "run-1")).resolves.toMatchObject({ covered: false });
    expect(adapter.download).not.toHaveBeenCalled();
  });

  it("verifies a good archive and fails a tampered one", async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), "verify-run-files-"));
    try {
      const docs = path.join(base, "uploads");
      await fs.mkdir(path.join(docs, ORG_ID), { recursive: true });
      await fs.writeFile(path.join(docs, ORG_ID, "a.txt"), "hello");
      const trees = { documents: [docs], avatars: path.join(docs, "avatars"), branding: path.join(docs, "branding"), face: path.join(docs, "face"), staging: path.join(docs, "incoming"), hr: path.join(base, "hr") };
      const archive = path.join(base, "a.files.tar.gz");
      const built = await buildWorkspaceFilesArchive({ orgId: ORG_ID, refs: { documents: [], avatarUrls: [], logoFile: null }, trees, outFile: archive, maxBytes: 1_000_000, dumpObjectKey: "k.sql" });
      if (built.status !== "SUCCEEDED") throw new Error("build failed");
      const metadata = { files: { status: "SUCCEEDED", objectKey: "acme/a.files.tar.gz", bytes: built.bytes, checksum: built.checksum, count: built.count, missing: 0 } };

      adapter.download.mockImplementation(async (_key: string, to: string) => fs.copyFile(archive, to));
      await expect(verifyRunFiles(adapter, metadata, "run-ok")).resolves.toMatchObject({ covered: true, count: 1 });
      expect(adapter.download).toHaveBeenCalledWith("acme/a.files.tar.gz", expect.any(String));

      adapter.download.mockImplementation(async (_key: string, to: string) => fs.writeFile(to, "not the archive"));
      await expect(verifyRunFiles(adapter, metadata, "run-bad")).rejects.toThrow(/checksum/i);
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  });
});
