/**
 * Storage phase C: backups (phase A) and the storage meter (phase B) with a remote driver. The
 * workspace's objects are listed once under its own `<orgId>/` prefix and mapped onto the archive paths
 * the disk layout uses; a disk copy of the same file (every file after a migration) is neither archived
 * nor counted twice; avatars and the logo still need a row naming them; another org's prefix is never
 * listed.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeObjectStore, type FakeObjectStore } from "../helpers/fake-object-store.js";

vi.mock("../../src/config/prisma.js", () => ({ getTenantClient: vi.fn() }));

const { buildWorkspaceFilesArchive, collectWorkspaceFiles, verifyFilesArchive } = await import("../../src/services/backup-files.service.js");
const { WorkspaceFiles } = await import("../../src/services/file-store/file-store.js");
const { breakdownOf } = await import("../../src/services/storage-quota.service.js");
const { extractTarGz } = await import("../../src/utils/tar-archive.js");
type Trees = Parameters<typeof collectWorkspaceFiles>[2];

const ORG_A = "0a0a0a0a-0000-4000-8000-00000000000a";
const ORG_B = "0b0b0b0b-0000-4000-8000-00000000000b";
const USER_A = "1a1a1a1a-0000-4000-8000-00000000000a";
const HR_ID = "11111111-0000-4000-8000-000000000001";

let base: string;
let trees: Trees;
let fake: FakeObjectStore;

const putLocal = async (file: string, content: string) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
};
const putRemote = (key: string, content: string) => fake.objects.set(key, { body: Buffer.from(content), modifiedAt: new Date() });

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "backup-remote-test-"));
  const uploads = path.join(base, "uploads");
  trees = { documents: [uploads], avatars: path.join(uploads, "avatars"), branding: path.join(uploads, "branding"), face: path.join(uploads, "face"), staging: path.join(uploads, "incoming"), hr: path.join(base, "hr") };
  fake = fakeObjectStore();
  // Migrated: in both places. Remote only: written after the switch. Disk only: not migrated yet.
  await putLocal(path.join(uploads, ORG_A, "migrated.pdf"), "MIGRATED");
  putRemote(`${ORG_A}/documents/migrated.pdf`, "MIGRATED");
  putRemote(`${ORG_A}/documents/new.pdf`, "NEW REMOTE");
  await putLocal(path.join(uploads, ORG_A, "disk-only.pdf"), "DISK ONLY");
  await putLocal(path.join(uploads, "legacy-a.png"), "LEGACY");
  putRemote(`${ORG_A}/documents/legacy-a.png`, "LEGACY");
  putRemote(`${ORG_A}/avatars/${USER_A}/a.png`, "AVATAR");
  putRemote(`${ORG_A}/avatars/${USER_A}/stale.png`, "NO ROW NAMES ME");
  putRemote(`${ORG_A}/branding/logo-a.png`, "LOGO");
  await putLocal(path.join(trees.hr, ORG_A, `${HR_ID}.bin`), "SEALED");
  putRemote(`${ORG_A}/hr/${HR_ID}.bin`, "SEALED");
  putRemote(`${ORG_B}/documents/b.pdf`, "OTHER ORG");
});
afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

const refsA = { documents: [{ url: "/uploads/legacy-a.png", storageKey: null }], avatarUrls: [`/uploads/avatars/${USER_A}/a.png`], logoFile: "logo-a.png" };

describe("collectWorkspaceFiles with a remote store", () => {
  it("takes each file once, remote copy first, mapped onto the disk archive paths", async () => {
    const collected = await collectWorkspaceFiles(ORG_A, refsA, trees, new WorkspaceFiles(fake));
    const byPath = new Map(collected.files.map((f) => [f.archivePath, f]));
    expect([...byPath.keys()].sort()).toEqual(
      [
        `avatars/${USER_A}/a.png`,
        "branding/logo-a.png",
        `documents/${ORG_A}/disk-only.pdf`,
        `documents/${ORG_A}/migrated.pdf`,
        `documents/${ORG_A}/new.pdf`,
        "documents/legacy-a.png",
        `hr/${ORG_A}/${HR_ID}.bin`
      ].sort()
    );
    expect(byPath.get(`documents/${ORG_A}/migrated.pdf`)?.remote).toEqual({ area: "documents", relative: "migrated.pdf" });
    expect(byPath.get(`documents/${ORG_A}/disk-only.pdf`)?.remote).toBeUndefined();
    expect(collected.missing).toEqual([]);
    // One listing, of this org's prefix only.
    expect(fake.calls.filter((c) => c.startsWith("list"))).toEqual([`list ${ORG_A}/`]);
  });

  it("the meter counts only what live rows reach, each file once", async () => {
    const refs = { ...refsA, orgDocumentNames: new Set(["migrated.pdf", "disk-only.pdf"]) };
    const collected = await collectWorkspaceFiles(ORG_A, refs, trees, new WorkspaceFiles(fake));
    const breakdown = breakdownOf(collected);
    // migrated (8) + disk-only (9) + legacy (6); new.pdf has no live row.
    expect(breakdown.attachments).toBe(8 + 9 + 6);
    expect(breakdown.avatars).toBe(6);
    expect(breakdown.logo).toBe(4);
    expect(breakdown.hrDocuments).toBe(6);
  });

  it("the archive holds the remote bytes, verifies, and names the store in its manifest", async () => {
    const outFile = path.join(base, "out.files.tar.gz");
    const built = await buildWorkspaceFilesArchive({ orgId: ORG_A, refs: refsA, trees, outFile, maxBytes: 10 * 1024 * 1024, dumpObjectKey: "a/a.sql", remote: new WorkspaceFiles(fake) });
    expect(built.status).toBe("SUCCEEDED");
    if (built.status !== "SUCCEEDED") return;
    expect(built.count).toBe(7);
    await expect(verifyFilesArchive(outFile, built.checksum, path.join(base, "verify"))).resolves.toMatchObject({ count: 7 });
    const scratch = path.join(base, "x");
    await fs.mkdir(scratch);
    await extractTarGz(outFile, scratch);
    expect(await fs.readFile(path.join(scratch, "documents", ORG_A, "new.pdf"), "utf8")).toBe("NEW REMOTE");
    const manifest = JSON.parse(await fs.readFile(path.join(scratch, "manifest.json"), "utf8")) as { trees: Record<string, string> };
    expect(manifest.trees.remoteStore).toBe("s3");
    expect(JSON.stringify(manifest)).not.toContain("OTHER ORG");
  });

  it("an object deleted between the listing and the archive is recorded missing, not fatal", async () => {
    const remote = new WorkspaceFiles(fake);
    const original = fake.open.bind(fake);
    fake.open = async (key) => (key.endsWith("new.pdf") ? null : original(key));
    const built = await buildWorkspaceFilesArchive({ orgId: ORG_A, refs: refsA, trees, outFile: path.join(base, "o.tar.gz"), maxBytes: 10 * 1024 * 1024, dumpObjectKey: "a/a.sql", remote });
    expect(built).toMatchObject({ status: "SUCCEEDED", count: 6, missing: 1 });
  });
});
