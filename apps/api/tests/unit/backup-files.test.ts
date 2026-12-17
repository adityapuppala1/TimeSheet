/**
 * Storage phase A: what goes into a workspace's files archive, and how a restore proves it.
 *
 * THE MAIN RISK IS TENANT ISOLATION. Every storage tree is shared by every workspace on the host, so
 * the archive must prove membership per file: an org-id path segment equal to the workspace id, or a
 * row in that workspace's own database naming the file. These build two workspaces whose files sit
 * side by side in the same directories and check that each archive holds only its own.
 *
 * Every directory is a temp tree passed in explicitly, so nothing here reads the developer's .env
 * (which may set STORAGE_HR_DIR) or the real upload directories.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/config/prisma.js", () => ({ getTenantClient: vi.fn() }));

const {
  buildWorkspaceFilesArchive,
  collectWorkspaceFiles,
  filesArchiveKey,
  legacyDocumentNames,
  orgDocumentNames,
  readCountedFileRefs,
  readWorkspaceFileRefs,
  verifyFilesArchive
} = await import("../../src/services/backup-files.service.js");
const { extractTarGz } = await import("../../src/utils/tar-archive.js");
type Trees = Parameters<typeof collectWorkspaceFiles>[2];
type Refs = Parameters<typeof collectWorkspaceFiles>[1];

const ORG_A = "0a0a0a0a-0000-4000-8000-00000000000a";
const ORG_B = "0b0b0b0b-0000-4000-8000-00000000000b";
const USER_A = "1a1a1a1a-0000-4000-8000-00000000000a";
const USER_B = "1b1b1b1b-0000-4000-8000-00000000000b";

let base: string;
let trees: Trees;

async function put(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "backup-files-test-"));
  const uploads = path.join(base, "uploads");
  trees = {
    documents: [uploads],
    avatars: path.join(uploads, "avatars"),
    branding: path.join(uploads, "branding"),
    face: path.join(uploads, "face"),
    staging: path.join(uploads, "incoming"),
    hr: path.join(base, "hr-private")
  };
  // Two workspaces, every file in the same shared directories.
  await put(path.join(uploads, ORG_A, "a-attachment.webp"), "A attachment");
  await put(path.join(uploads, ORG_A, "nested", "a-reqdoc.pdf"), "A requirements doc");
  await put(path.join(uploads, ORG_B, "b-attachment.webp"), "B attachment");
  await put(path.join(uploads, "legacy-a.png"), "A legacy flat file");
  await put(path.join(uploads, "legacy-a2.txt.gz"), "A legacy gzipped");
  await put(path.join(uploads, "legacy-b.png"), "B legacy flat file");
  await put(path.join(trees.avatars, USER_A, "avatar-a.webp"), "A avatar");
  await put(path.join(trees.avatars, USER_B, "avatar-b.webp"), "B avatar");
  await put(path.join(trees.branding, "logo-a.png"), "A logo");
  await put(path.join(trees.branding, "logo-b.png"), "B logo");
  await put(path.join(trees.hr, ORG_A, "11111111-0000-4000-8000-000000000001.bin"), "A sealed HR file");
  await put(path.join(trees.hr, ORG_B, "22222222-0000-4000-8000-000000000002.bin"), "B sealed HR file");
  // Biometric imagery and a half-written upload: never in any archive.
  await put(path.join(trees.face, ORG_A, USER_A, "face.jpg"), "A face");
  await put(path.join(trees.staging, "raw-upload"), "staging");
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

const refsFor = (org: "A" | "B"): Refs =>
  org === "A"
    ? {
        documents: [{ url: "/uploads/legacy-a.png", storageKey: null }, { url: "/uploads/legacy-a2.txt", storageKey: "legacy-a2.txt.gz" }],
        avatarUrls: [`/uploads/avatars/${USER_A}/avatar-a.webp`],
        logoFile: "logo-a.png"
      }
    : {
        documents: [{ url: "/uploads/legacy-b.png", storageKey: null }],
        avatarUrls: [`/uploads/avatars/${USER_B}/avatar-b.webp`],
        logoFile: "logo-b.png"
      };

const archivePaths = async (orgId: string, refs: Refs) => (await collectWorkspaceFiles(orgId, refs, trees)).files.map((f) => f.archivePath).sort();

describe("collectWorkspaceFiles — tenant isolation", () => {
  it("two workspaces sharing every directory each get only their own files", async () => {
    expect(await archivePaths(ORG_A, refsFor("A"))).toEqual(
      [
        `avatars/${USER_A}/avatar-a.webp`,
        "branding/logo-a.png",
        `documents/${ORG_A}/a-attachment.webp`,
        `documents/${ORG_A}/nested/a-reqdoc.pdf`,
        "documents/legacy-a.png",
        "documents/legacy-a2.txt.gz",
        `hr/${ORG_A}/11111111-0000-4000-8000-000000000001.bin`
      ].sort()
    );
    expect(await archivePaths(ORG_B, refsFor("B"))).toEqual(
      [
        `avatars/${USER_B}/avatar-b.webp`,
        "branding/logo-b.png",
        `documents/${ORG_B}/b-attachment.webp`,
        "documents/legacy-b.png",
        `hr/${ORG_B}/22222222-0000-4000-8000-000000000002.bin`
      ].sort()
    );
  });

  it("ignores a row in this workspace that names another workspace's org directory", async () => {
    const refs: Refs = { documents: [{ url: `/uploads/${ORG_B}/b-attachment.webp`, storageKey: `${ORG_B}/b-attachment.webp` }], avatarUrls: [], logoFile: null };
    const paths = await archivePaths(ORG_A, refs);
    expect(paths.some((p) => p.includes(ORG_B))).toBe(false);
  });

  it("never includes face imagery or the staging tree, and says why in the result", async () => {
    const result = await collectWorkspaceFiles(ORG_A, refsFor("A"), trees);
    expect(result.files.some((f) => f.absolutePath.startsWith(trees.face))).toBe(false);
    expect(result.files.some((f) => f.absolutePath.startsWith(trees.staging))).toBe(false);
  });

  it("refuses a row that climbs out of the avatars tree", async () => {
    const refs: Refs = { documents: [], avatarUrls: [`/uploads/avatars/../face/${ORG_A}/${USER_A}/face.jpg`], logoFile: null };
    const result = await collectWorkspaceFiles(ORG_A, refs, trees);
    expect(result.files.some((f) => f.archivePath.startsWith("avatars/"))).toBe(false);
  });

  it("counts a file a row names but the disk does not have, and carries on", async () => {
    const refs: Refs = { ...refsFor("A"), documents: [...refsFor("A").documents, { url: "/uploads/gone.png", storageKey: null }] };
    const result = await collectWorkspaceFiles(ORG_A, refs, trees);
    expect(result.missing).toEqual(["documents/gone.png"]);
    expect(result.files).toHaveLength(7);
  });
});

describe("collectWorkspaceFiles — symlinks are never followed", () => {
  it("skips a directory link that points outside the tree", async () => {
    const outside = path.join(base, "outside");
    await put(path.join(outside, "secret.txt"), "not a workspace file");
    // A junction needs no privilege on Windows; on POSIX the type argument is ignored.
    await fs.symlink(outside, path.join(trees.documents[0], ORG_A, "escape"), "junction");

    const result = await collectWorkspaceFiles(ORG_A, refsFor("A"), trees);
    expect(result.files.some((f) => f.absolutePath.includes("outside"))).toBe(false);
    expect(result.skipped).toContainEqual({ path: `documents/${ORG_A}/escape`, reason: "symlink" });
  });

  it("skips the whole org directory when it is itself a link", async () => {
    const outside = path.join(base, "outside-hr");
    await put(path.join(outside, "stolen.bin"), "x");
    await fs.rm(path.join(trees.hr, ORG_A), { recursive: true });
    await fs.symlink(outside, path.join(trees.hr, ORG_A), "junction");

    const result = await collectWorkspaceFiles(ORG_A, refsFor("A"), trees);
    expect(result.files.some((f) => f.archivePath.startsWith("hr/"))).toBe(false);
    expect(result.skipped).toContainEqual({ path: `hr/${ORG_A}`, reason: "symlink" });
  });

  it("skips a row-named file reached through a linked directory", async () => {
    const outside = path.join(base, "outside-avatar");
    await put(path.join(outside, "avatar-a.webp"), "x");
    await fs.rm(path.join(trees.avatars, USER_A), { recursive: true });
    await fs.symlink(outside, path.join(trees.avatars, USER_A), "junction");

    const result = await collectWorkspaceFiles(ORG_A, refsFor("A"), trees);
    expect(result.files.some((f) => f.archivePath.startsWith("avatars/"))).toBe(false);
    expect(result.skipped).toContainEqual({ path: `avatars/${USER_A}/avatar-a.webp`, reason: "symlink" });
  });
});

describe("legacyDocumentNames", () => {
  it("returns flat names (and their .gz twin) for pre-org rows, nothing for org-segmented ones", () => {
    expect(legacyDocumentNames({ url: "/uploads/old%20file.png", storageKey: null })).toEqual(["old file.png", "old file.png.gz"]);
    expect(legacyDocumentNames({ url: "/uploads/a.txt", storageKey: "a.txt.gz" })).toEqual(["a.txt.gz", "a.txt"]);
    expect(legacyDocumentNames({ url: `/uploads/${ORG_A}/x.png`, storageKey: `${ORG_A}/x.png` })).toEqual([]);
    expect(legacyDocumentNames({ url: "https://elsewhere.example/x.png", storageKey: null })).toEqual([]);
    expect(legacyDocumentNames({ url: "/uploads/../../etc/passwd", storageKey: null })).toEqual([]);
  });
});

describe("readWorkspaceFileRefs", () => {
  it("pages through both attachment tables and keeps only legacy flat rows", async () => {
    const page = (rows: Array<{ id: string; url: string; storageKey: string | null }>) =>
      vi.fn(async ({ cursor }: { cursor?: { id: string } }) => (cursor ? rows.slice(rows.findIndex((r) => r.id === cursor.id) + 1) : rows).slice(0, 2));
    const client = {
      attachment: { findMany: page([{ id: "1", url: "/uploads/flat.png", storageKey: null }, { id: "2", url: `/uploads/${ORG_A}/x.png`, storageKey: `${ORG_A}/x.png` }, { id: "3", url: "/uploads/flat2.png", storageKey: null }]) },
      ticketAttachment: { findMany: page([{ id: "9", url: "/uploads/t.png", storageKey: null }]) },
      user: { findMany: vi.fn(async () => [{ avatarUrl: "/uploads/avatars/u/a.webp" }]) },
      workspaceBranding: { findFirst: vi.fn(async () => ({ logoFile: "logo.png" })) }
    };
    const refs = await readWorkspaceFileRefs(client as never);
    expect(refs.documents.map((d) => d.url)).toEqual(["/uploads/flat.png", "/uploads/flat2.png", "/uploads/t.png"]);
    expect(refs.avatarUrls).toEqual(["/uploads/avatars/u/a.webp"]);
    expect(refs.logoFile).toBe("logo.png");
  });
});

/*
 * Storage phase B's meter counts what the workspace can still reach, not every file left in its
 * directory: a deleted attachment's file stays on disk (and in backups), and so do the files a
 * multi-file upload wrote before a later file in it failed. Backups keep walking the whole directory.
 */
describe("the storage meter's references (only files a live row names)", () => {
  it("derives the on-disk names from a storage key, an encoded or raw URL, and the .gz twin; never another workspace's", () => {
    expect(orgDocumentNames(ORG_A, { url: `/uploads/${ORG_A}/a%20b.txt`, storageKey: `${ORG_A}/a b.txt.gz` })).toEqual(["a b.txt.gz", "a b.txt", "a%20b.txt"]);
    expect(orgDocumentNames(ORG_A, { url: `/uploads/${ORG_A}/raw-name.pdf`, storageKey: null })).toEqual(["raw-name.pdf", "raw-name.pdf.gz"]);
    expect(orgDocumentNames(ORG_A, { url: `/uploads/${ORG_B}/b.pdf`, storageKey: `${ORG_B}/b.pdf` })).toEqual([]);
    expect(orgDocumentNames(ORG_A, { url: `/uploads/${ORG_A}/..%2F..%2Fetc`, storageKey: null })).toEqual(["..%2F..%2Fetc"]);
    expect(orgDocumentNames(ORG_A, { url: "/uploads/legacy.png", storageKey: null })).toEqual([]);
  });

  it("counts only the org-directory files a row names: an orphan from a failed multi-file upload is left out", async () => {
    // The first two files of a three-file upload were written; the third was refused, so no row names them.
    await put(path.join(trees.documents[0], ORG_A, "orphan-1.webp"), "written, then the upload failed");
    await put(path.join(trees.documents[0], ORG_A, "orphan-2.pdf"), "written, then the upload failed");
    const refs: Refs = { ...refsFor("A"), orgDocumentNames: new Set(["a-attachment.webp", "not-on-disk.pdf"]) };
    const paths = await archivePaths(ORG_A, refs);
    expect(paths.filter((p) => p.startsWith(`documents/${ORG_A}/`))).toEqual([`documents/${ORG_A}/a-attachment.webp`]);
    // Everything else is still counted as before.
    expect(paths).toContain("documents/legacy-a.png");
    expect(paths).toContain(`hr/${ORG_A}/11111111-0000-4000-8000-000000000001.bin`);
    // A backup (no name set) still takes the whole directory, orphans included.
    expect(await archivePaths(ORG_A, refsFor("A"))).toContain(`documents/${ORG_A}/orphan-1.webp`);
  });

  it("counts a referenced file once even when it sits in both the configured and the legacy documents directory", async () => {
    const legacy = path.join(base, "old-uploads");
    await put(path.join(legacy, ORG_A, "a-attachment.webp"), "an older copy");
    const both = { ...trees, documents: [trees.documents[0], legacy] };
    const result = await collectWorkspaceFiles(ORG_A, { documents: [], avatarUrls: [], logoFile: null, orgDocumentNames: new Set(["a-attachment.webp"]) }, both);
    expect(result.files.map((f) => f.archivePath).filter((p) => p.includes("a-attachment"))).toEqual([`documents/${ORG_A}/a-attachment.webp`]);
  });

  it("reads only live rows (an attachment of a deleted ticket or timesheet does not count) and names every row-backed file", async () => {
    const calls: Record<string, unknown[]> = {};
    const table = (name: string, rows: Array<Record<string, unknown>>) => ({
      findMany: vi.fn(async (args: { cursor?: { id: string } }) => {
        calls[name] ??= [];
        calls[name].push(args);
        return (args.cursor ? rows.slice(rows.findIndex((r) => r.id === args.cursor!.id) + 1) : rows).slice(0, 2);
      })
    });
    const client = {
      attachment: table("attachment", [
        { id: "1", url: `/uploads/${ORG_A}/t1.webp`, storageKey: `${ORG_A}/t1.webp` },
        { id: "2", url: "/uploads/flat.png", storageKey: null },
        { id: "3", url: `/uploads/${ORG_A}/t3.txt`, storageKey: `${ORG_A}/t3.txt.gz` }
      ]),
      ticketAttachment: table("ticketAttachment", [{ id: "9", url: `/uploads/${ORG_A}/mail-in.pdf`, storageKey: null }]),
      leaveRequest: table("leaveRequest", [{ id: "L", attachmentUrl: `/uploads/${ORG_A}/sick-note.pdf` }]),
      requirementsDocument: table("requirementsDocument", [{ id: "R", sourceDocumentPath: "reqdoc-1.pdf" }, { id: "R2", sourceDocumentPath: "../escape.pdf" }]),
      user: { findMany: vi.fn(async () => [{ avatarUrl: "/uploads/avatars/u/a.webp" }]) },
      workspaceBranding: { findFirst: vi.fn(async () => ({ logoFile: "logo.png" })) }
    };
    const refs = await readCountedFileRefs(client as never, ORG_A);
    expect(calls.attachment[0]).toMatchObject({ where: { timesheet: { deletedAt: null } } });
    expect(calls.ticketAttachment[0]).toMatchObject({ where: { ticket: { deletedAt: null } } });
    expect(calls.attachment).toHaveLength(3); // paged: 2 + 1 + the empty page
    expect([...refs.orgDocumentNames].sort()).toEqual(
      ["mail-in.pdf", "mail-in.pdf.gz", "reqdoc-1.pdf", "sick-note.pdf", "sick-note.pdf.gz", "t1.webp", "t1.webp.gz", "t3.txt", "t3.txt.gz"].sort()
    );
    expect(refs.documents.map((d) => d.url)).toEqual(["/uploads/flat.png"]);
    expect(refs.avatarUrls).toEqual(["/uploads/avatars/u/a.webp"]);
    expect(refs.logoFile).toBe("logo.png");
  });
});

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

describe("buildWorkspaceFilesArchive", () => {
  it("writes a manifest with path, bytes and sha256 per file, says face imagery is excluded, and counts missing files", async () => {
    const out = path.join(base, "a.files.tar.gz");
    const refs: Refs = { ...refsFor("A"), documents: [...refsFor("A").documents, { url: "/uploads/gone.png", storageKey: null }] };
    const result = await buildWorkspaceFilesArchive({ orgId: ORG_A, refs, trees, outFile: out, maxBytes: 10 * 1024 * 1024, dumpObjectKey: "acme/acme-1.sql" });

    expect(result).toMatchObject({ status: "SUCCEEDED", count: 7, missing: 1 });
    if (result.status !== "SUCCEEDED") throw new Error("unreachable");
    expect(result.checksum).toBe(sha(await fs.readFile(out)));
    expect(result.bytes).toBe((await fs.stat(out)).size);

    const dest = path.join(base, "extract");
    await fs.mkdir(dest);
    await extractTarGz(out, dest);
    const manifest = JSON.parse(await fs.readFile(path.join(dest, "manifest.json"), "utf8"));
    expect(manifest.organizationId).toBe(ORG_A);
    expect(manifest.dumpObjectKey).toBe("acme/acme-1.sql");
    expect(manifest.files).toContainEqual({ path: "branding/logo-a.png", bytes: 6, sha256: sha("A logo") });
    expect(manifest.missing).toEqual(["documents/gone.png"]);
    expect(manifest.excluded.face).toMatch(/face/i);
    expect(manifest.excluded.hrDataKeys).toMatch(/HR_DATA_KEYS/);
    expect(JSON.stringify(manifest)).not.toContain(ORG_B);
  });

  it("refuses to build past the cap and leaves no file behind", async () => {
    const out = path.join(base, "big.files.tar.gz");
    const result = await buildWorkspaceFilesArchive({ orgId: ORG_A, refs: refsFor("A"), trees, outFile: out, maxBytes: 20, dumpObjectKey: "k.sql" });
    expect(result).toMatchObject({ status: "TOO_LARGE" });
    expect(result.status === "TOO_LARGE" && result.reason).toMatch(/cap/i);
    await expect(fs.stat(out)).rejects.toThrow();
  });
});

describe("verifyFilesArchive — the test restore's half for files", () => {
  async function built(): Promise<{ file: string; checksum: string }> {
    const file = path.join(base, "ok.files.tar.gz");
    const result = await buildWorkspaceFilesArchive({ orgId: ORG_A, refs: refsFor("A"), trees, outFile: file, maxBytes: 10 * 1024 * 1024, dumpObjectKey: "k.sql" });
    if (result.status !== "SUCCEEDED") throw new Error("build failed");
    return { file, checksum: result.checksum };
  }

  it("passes a good archive and removes its scratch directory", async () => {
    const { file, checksum } = await built();
    const scratch = path.join(base, "scratch");
    await expect(verifyFilesArchive(file, checksum, scratch)).resolves.toMatchObject({ count: 7 });
    await expect(fs.stat(scratch)).rejects.toThrow();
  });

  it("fails an archive whose bytes are not the ones recorded", async () => {
    const { file } = await built();
    await expect(verifyFilesArchive(file, "0".repeat(64), path.join(base, "scratch"))).rejects.toThrow(/checksum/i);
  });

  it("fails an archive whose file no longer matches its manifest hash, even with a fresh outer checksum", async () => {
    const { file } = await built();
    const dest = path.join(base, "re");
    await fs.mkdir(dest);
    await extractTarGz(file, dest);
    await fs.writeFile(path.join(dest, "branding", "logo-a.png"), "tampered");
    // Re-pack by hand with the original manifest, so only the per-file hash can catch it.
    const { createTarGzWriter } = await import("../../src/utils/tar-archive.js");
    const tampered = path.join(base, "tampered.tar.gz");
    const writer = createTarGzWriter(tampered);
    await writer.addFile("branding/logo-a.png", path.join(dest, "branding", "logo-a.png"));
    await writer.addFile("manifest.json", path.join(dest, "manifest.json"));
    await writer.finish();
    const checksum = sha(await fs.readFile(tampered));
    const scratch = path.join(base, "scratch");
    await expect(verifyFilesArchive(tampered, checksum, scratch)).rejects.toThrow(/does not match|missing/i);
    await expect(fs.stat(scratch)).rejects.toThrow();
  });

  it("fails an archive holding a traversal entry", async () => {
    const block = Buffer.alloc(512);
    block.write("../../evil.txt", 0, "utf8");
    block.write("0000644\0", 100);
    block.write(`${(4).toString(8).padStart(11, "0")}\0`, 124);
    block.write("0", 156);
    block.write("ustar\0", 257);
    block.write("00", 263);
    block.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of block) sum += byte;
    block.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    const data = Buffer.concat([block, Buffer.from("evil"), Buffer.alloc(508), Buffer.alloc(1024)]);
    const file = path.join(base, "traversal.tar.gz");
    await fs.writeFile(file, zlib.gzipSync(data));
    await expect(verifyFilesArchive(file, sha(await fs.readFile(file)), path.join(base, "scratch"))).rejects.toThrow(/unsafe path/i);
    await expect(fs.stat(path.join(base, "evil.txt"))).rejects.toThrow();
  });
});

describe("filesArchiveKey", () => {
  it("sits next to the dump: same key, .sql replaced by .files.tar.gz", () => {
    expect(filesArchiveKey("acme/acme-2026-12-17T02-00-00-000Z.sql")).toBe("acme/acme-2026-12-17T02-00-00-000Z.files.tar.gz");
  });
});
