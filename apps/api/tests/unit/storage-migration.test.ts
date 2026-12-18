/**
 * Storage phase C: `storage:migrate` copies a workspace's disk files into the remote store. A dry run
 * writes nothing; --apply copies create-only and verifies size + sha256; a second run is a no-op; a
 * differing stored object is a conflict and is never overwritten; a copy that fails verification is
 * removed from the store; and no local file is ever deleted. A re-run (and every dry run) decides from
 * one list plus the sha256 recorded on each copy, so it downloads nothing it already copied.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeObjectStore, sdkError, type FakeObjectStore } from "../helpers/fake-object-store.js";

vi.mock("../../src/config/prisma.js", () => ({ getTenantClient: vi.fn() }));

const { WorkspaceFiles } = await import("../../src/services/file-store/file-store.js");
const { migrateWorkspaceFiles, parseStorageMigrateArgs, remoteTargetForArchivePath, storageMigrateExitCode, formatStorageMigrationReport } = await import(
  "../../src/services/file-store/storage-migration.service.js"
);
type Trees = Parameters<typeof migrateWorkspaceFiles>[0]["trees"];

const ORG = "0a0a0a0a-0000-4000-8000-00000000000a";
const OTHER = "0b0b0b0b-0000-4000-8000-00000000000b";
const USER = "1a1a1a1a-0000-4000-8000-00000000000a";
const HR_ID = "11111111-0000-4000-8000-000000000001";

let base: string;
let trees: Trees;
let fake: FakeObjectStore;
const refs = { documents: [{ url: "/uploads/legacy%20file.png", storageKey: null }], avatarUrls: [`/uploads/avatars/${USER}/a.png`], logoFile: "logo.png" };

async function put(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "storage-migrate-test-"));
  const uploads = path.join(base, "uploads");
  trees = { documents: [uploads], avatars: path.join(uploads, "avatars"), branding: path.join(uploads, "branding"), face: path.join(uploads, "face"), staging: path.join(uploads, "incoming"), hr: path.join(base, "hr") };
  fake = fakeObjectStore();
  await put(path.join(uploads, ORG, "a.pdf"), "ATTACHMENT");
  await put(path.join(uploads, ORG, "notes.txt.gz"), "GZ");
  await put(path.join(uploads, ORG, "nested", "deep.pdf"), "NESTED");
  await put(path.join(uploads, OTHER, "b.pdf"), "OTHER ORG");
  await put(path.join(uploads, "legacy file.png"), "LEGACY");
  await put(path.join(trees.avatars, USER, "a.png"), "AVATAR");
  await put(path.join(trees.branding, "logo.png"), "LOGO");
  await put(path.join(trees.hr, ORG, `${HR_ID}.bin`), "SEALED");
  await put(path.join(trees.face, ORG, USER, "face.jpg"), "BIOMETRIC");
  await put(path.join(trees.staging, "raw"), "STAGED");
});
afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

const run = (apply: boolean) => migrateWorkspaceFiles({ orgId: ORG, refs, trees, remote: new WorkspaceFiles(fake), apply });
const EXPECTED_KEYS = [
  `${ORG}/documents/a.pdf`,
  `${ORG}/documents/notes.txt.gz`,
  `${ORG}/documents/legacy file.png`,
  `${ORG}/avatars/${USER}/a.png`,
  `${ORG}/branding/logo.png`,
  `${ORG}/hr/${HR_ID}.bin`
].sort();

describe("storage:migrate", () => {
  it("maps archive paths onto the keys the live code reads", () => {
    expect(remoteTargetForArchivePath(ORG, `documents/${ORG}/a.pdf`)).toEqual({ area: "documents", relative: "a.pdf" });
    expect(remoteTargetForArchivePath(ORG, `documents-legacy/${ORG}/a.pdf`)).toEqual({ area: "documents", relative: "a.pdf" });
    expect(remoteTargetForArchivePath(ORG, "documents/old.png")).toEqual({ area: "documents", relative: "old.png" });
    expect(remoteTargetForArchivePath(ORG, `hr/${ORG}/${HR_ID}.bin`)).toEqual({ area: "hr", relative: `${HR_ID}.bin` });
    expect(remoteTargetForArchivePath(ORG, `documents/${ORG}/nested/deep.pdf`)).toBeNull();
    expect(remoteTargetForArchivePath(ORG, `hr/${OTHER}/${HR_ID}.bin`)).toBeNull();
    expect(remoteTargetForArchivePath(ORG, "face/x.jpg")).toBeNull();
  });

  it("a dry run writes nothing and counts what it would copy", async () => {
    const report = await run(false);
    expect(report).toMatchObject({ wouldCopy: 6, copied: 0, present: 0, conflicts: [], failed: [] });
    expect(report.skipped).toEqual([{ path: `documents/${ORG}/nested/deep.pdf`, reason: "no-live-key" }]);
    expect(fake.calls.filter((c) => c.startsWith("put"))).toEqual([]);
    // Decided from one listing: nothing is opened or downloaded.
    expect(fake.calls.filter((c) => c.startsWith("list"))).toEqual([`list ${ORG}/`]);
    expect(fake.calls.filter((c) => c.startsWith("open"))).toEqual([]);
    expect(storageMigrateExitCode([report], 0)).toBe(3);
  });

  it("--apply copies this workspace's files only, verifies them, and deletes nothing local", async () => {
    const report = await run(true);
    expect(report).toMatchObject({ copied: 6, present: 0, conflicts: [], failed: [] });
    expect([...fake.objects.keys()].sort()).toEqual(EXPECTED_KEYS);
    expect(fake.objects.get(`${ORG}/documents/legacy file.png`)?.body.toString()).toBe("LEGACY");
    // Face, staging and the other org never leave; every local file is still there.
    expect([...fake.objects.keys()].some((k) => /face|incoming|OTHER|0b0b/.test(k))).toBe(false);
    await expect(fs.readFile(path.join(trees.documents[0], ORG, "a.pdf"), "utf8")).resolves.toBe("ATTACHMENT");
    await expect(fs.readFile(path.join(trees.hr, ORG, `${HR_ID}.bin`), "utf8")).resolves.toBe("SEALED");
    expect(storageMigrateExitCode([report], 0)).toBe(0);
  });

  it("is idempotent: a second run (or a dry run) finds everything present, writes nothing and downloads nothing", async () => {
    await run(true);
    for (const apply of [true, false]) {
      fake.calls.length = 0;
      const again = await run(apply);
      expect(again).toMatchObject({ copied: 0, wouldCopy: 0, present: 6, failed: [], conflicts: [] });
      expect(fake.calls.filter((c) => c.startsWith("put"))).toEqual([]);
      // One list, then the recorded sha256 of each copy: never a download.
      expect(fake.calls.filter((c) => c.startsWith("list"))).toHaveLength(1);
      expect(fake.calls.filter((c) => c.startsWith("open"))).toEqual([]);
    }
  });

  it("a stored object of another size is a conflict without being opened", async () => {
    fake.objects.set(`${ORG}/documents/a.pdf`, { body: Buffer.from("SOMETHING LONGER THAN THE FILE"), modifiedAt: new Date() });
    const report = await run(false);
    expect(report.conflicts).toEqual([`documents/${ORG}/a.pdf`]);
    expect(fake.calls.filter((c) => c.startsWith("open") || c.startsWith("head"))).toEqual([]);
  });

  it("an object of the same size with no recorded sha256 is hashed: equal is present, different is a conflict", async () => {
    // Written by something other than this script (no sha256 metadata), same length as the disk file.
    fake.objects.set(`${ORG}/documents/a.pdf`, { body: Buffer.from("ATTACHMENT"), modifiedAt: new Date() });
    fake.objects.set(`${ORG}/branding/logo.png`, { body: Buffer.from("LOGX"), modifiedAt: new Date() });
    const report = await run(false);
    expect(report.present).toBe(1);
    expect(report.conflicts).toEqual([`branding/logo.png`]);
    expect(fake.calls.filter((c) => c.startsWith("open")).sort()).toEqual([`open ${ORG}/branding/logo.png`, `open ${ORG}/documents/a.pdf`]);
  });

  it("a file deleted while it was being copied is removed from the store again and reported as skipped", async () => {
    const original = fake.put.bind(fake);
    fake.put = async (key, body, opts) => {
      await original(key, body, opts);
      // The app deleted the attachment between the read and the put.
      if (key.endsWith("/documents/a.pdf")) await fs.rm(path.join(trees.documents[0], ORG, "a.pdf"));
    };
    const report = await run(true);
    expect(fake.objects.has(`${ORG}/documents/a.pdf`)).toBe(false);
    expect(report.skipped).toContainEqual({ path: `documents/${ORG}/a.pdf`, reason: "vanished" });
    expect(report).toMatchObject({ copied: 5, failed: [], conflicts: [] });
    expect(formatStorageMigrationReport("acme", report, true).join("\n")).toMatch(/skipped documents\/.*a\.pdf \(deleted from the disk while it was being copied/);
  });

  it("a store failure is reported by code only, never the SDK's message", async () => {
    fake.put = async () => {
      throw sdkError();
    };
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const report = await run(true);
    expect(report.failed.map((f) => f.code)).toEqual(Array(6).fill("FILE_STORAGE_UNAVAILABLE"));
    const printed = [...formatStorageMigrationReport("acme", report, true), ...logged.mock.calls.map((c) => String(c[0]))].join("\n");
    expect(printed).not.toMatch(/secret-bucket|Access Denied|11111111\/documents/);
    logged.mockRestore();
  });

  it("a differing stored object is a conflict, never overwritten", async () => {
    fake.objects.set(`${ORG}/documents/a.pdf`, { body: Buffer.from("SOMETHING ELSE"), modifiedAt: new Date() });
    const report = await run(true);
    expect(report.conflicts).toEqual([`documents/${ORG}/a.pdf`]);
    expect(fake.objects.get(`${ORG}/documents/a.pdf`)?.body.toString()).toBe("SOMETHING ELSE");
    expect(storageMigrateExitCode([report], 0)).toBe(1);
    expect(formatStorageMigrationReport("acme", report, true).join("\n")).toMatch(/CONFLICT documents\/.*a\.pdf/);
  });

  it("a copy that reads back wrong is removed from the store and reported", async () => {
    const original = fake.put.bind(fake);
    fake.put = async (key, body, opts) => original(key, key.endsWith("a.pdf") ? Buffer.from("CORRUPTED") : body, opts);
    const report = await run(true);
    expect(report.failed).toEqual([{ path: `documents/${ORG}/a.pdf`, code: "VERIFY_MISMATCH" }]);
    expect(fake.objects.has(`${ORG}/documents/a.pdf`)).toBe(false);
    expect(report.copied).toBe(5);
  });

  it("parses only --apply and --help", () => {
    expect(parseStorageMigrateArgs([])).toEqual({ apply: false, help: false });
    expect(parseStorageMigrateArgs(["--apply"])).toEqual({ apply: true, help: false });
    expect(() => parseStorageMigrateArgs(["--force"])).toThrow(/Unknown/);
  });
});
