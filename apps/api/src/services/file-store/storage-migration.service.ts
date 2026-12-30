/**
 * WHAT: the rules of `npm run storage:migrate -w apps/api` (storage phase C): copy one workspace's
 * existing files from this host's disk into the remote store. scripts/storage-migrate.ts only loops
 * over the workspaces and prints the lines.
 *
 * WHICH FILES. Exactly the ones a backup takes (backup-files.service.ts#collectWorkspaceFiles over
 * readWorkspaceFileRefs, disk only): membership is proved by the org path segment or by a row in the
 * workspace's own database, links are never followed, and face imagery and `incoming/` are never
 * touched. Each archive path maps to the key the live code reads (`documents/<orgId>/<name>` →
 * `<orgId>/documents/<name>`, a legacy flat file likewise, `avatars/…`, `branding/…`, `hr/<orgId>/…`, `buddy/<orgId>/…`).
 * When the configured documents directory and the pre-relocation root both hold a name, the first one
 * (the one reads use) is copied.
 *
 * SAFE TO RE-RUN. A file already in the store with the same size and sha256 is "present" and left
 * alone, so a run that stopped half way just continues. One that differs is a CONFLICT: reported, never
 * overwritten. A copy is create-only, then read back and compared on size and sha256; a copy that does
 * not match is removed from the store (so reads keep falling back to the disk) and reported as failed.
 *
 * CHEAP TO RE-RUN. The workspace's objects are listed once. Absent is decided from that list; a size
 * that differs is a conflict from that list alone. Only a matching size is checked further, against the
 * sha256 this script records on every copy (object metadata, read with a HEAD), so a re-run and a dry
 * run download nothing they copied. An object of matching size with no recorded sha256 (written by
 * something else) is downloaded and hashed: the one case that still costs a download.
 *
 * A FILE DELETED MID-COPY. After the put the disk file is checked again; if it is gone (the app deleted
 * that document meanwhile), the object just written is removed and the file is reported as skipped,
 * so the store never keeps a copy of something the workspace deleted.
 *
 * NEVER DELETES A LOCAL FILE. Removing the disk copies is an operator decision for after a backup.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type { CollectedFile, StorageTrees, WorkspaceFileRefs } from "../backup-files.service.js";
import { collectWorkspaceFiles } from "../backup-files.service.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { ObjectExistsError, type WorkspaceFiles } from "./file-store.js";
import { tryObjectKeyFor, type FileArea } from "./object-key.js";

export interface StorageMigrateArgs {
  apply: boolean;
  help: boolean;
}

export function parseStorageMigrateArgs(argv: string[]): StorageMigrateArgs {
  const args: StorageMigrateArgs = { apply: false, help: false };
  for (const arg of argv) {
    if (arg === "--apply") args.apply = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

export interface StorageMigrationReport {
  copied: number;
  present: number;
  wouldCopy: number;
  /** Archive paths whose stored object differs from the disk file. Never overwritten. */
  conflicts: string[];
  failed: Array<{ path: string; code: string }>;
  /**
   * Not copied: `no-live-key` when no key the live code reads maps to it (a nested file in an org
   * directory, an unsafe name); `vanished` when it was deleted from the disk while being copied.
   */
  skipped: Array<{ path: string; reason: "no-live-key" | "vanished" }>;
  bytes: number;
}

/** The (area, relative) the live code reads for an archive path, or null when there is none. Pure. */
export function remoteTargetForArchivePath(orgId: string, archivePath: string): { area: FileArea; relative: string } | null {
  const segments = archivePath.split("/");
  const [top] = segments;
  let target: { area: FileArea; relative: string } | null = null;
  if (top === "documents" || top === "documents-legacy") {
    if (segments.length === 3 && segments[1] === orgId) target = { area: "documents", relative: segments[2] };
    else if (segments.length === 2) target = { area: "documents", relative: segments[1] };
  } else if (top === "avatars" && segments.length >= 2) {
    target = { area: "avatars", relative: segments.slice(1).join("/") };
  } else if (top === "branding" && segments.length === 2) {
    target = { area: "branding", relative: segments[1] };
  } else if (top === "hr" && segments.length === 3 && segments[1] === orgId) {
    target = { area: "hr", relative: segments[2] };
  } else if (top === "buddy" && segments.length === 3 && segments[1] === orgId) {
    target = { area: "buddy", relative: segments[2] };
  }
  return target && tryObjectKeyFor(orgId, target.area, target.relative) ? target : null;
}

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/** The disk file, opened without following a final link (the collector already refused any on the way). */
async function readLocal(file: CollectedFile): Promise<Buffer> {
  const handle = await fsp.open(file.absolutePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** size + sha256 of the stored object, or null when there is none. */
async function remoteDigest(remote: WorkspaceFiles, orgId: string, target: { area: FileArea; relative: string }): Promise<{ bytes: number; sha256: string } | null> {
  const opened = await remote.open(orgId, target.area, target.relative);
  if (!opened) return null;
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of opened.stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    bytes += buf.length;
    hash.update(buf);
  }
  return { bytes, sha256: hash.digest("hex") };
}

type Outcome = "copied" | "present" | "would-copy" | "conflict" | "vanished";
type Target = { area: FileArea; relative: string };
type Digest = { bytes: number; sha256: string };

/**
 * Whether the stored object is this disk file: true, false, or null when there is no object after all.
 * The recorded sha256 answers without a download; only an object without one is downloaded and hashed.
 */
async function storedMatches(remote: WorkspaceFiles, orgId: string, target: Target, local: Digest): Promise<boolean | null> {
  const head = await remote.head(orgId, target.area, target.relative);
  if (!head) return null;
  if (head.bytes !== local.bytes) return false;
  if (head.sha256) return head.sha256 === local.sha256;
  const digest = await remoteDigest(remote, orgId, target);
  return digest ? digest.bytes === local.bytes && digest.sha256 === local.sha256 : null;
}

/** False only when the disk file is gone (ENOENT); any other problem is thrown and reported. */
async function stillOnDisk(file: CollectedFile): Promise<boolean> {
  try {
    await fsp.lstat(file.absolutePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** `listedBytes` is the stored object's size from the one list, or undefined when the list had none. */
async function migrateOne(remote: WorkspaceFiles, orgId: string, file: CollectedFile, target: Target, listedBytes: number | undefined, apply: boolean): Promise<Outcome> {
  // Decided from the list alone: nothing is read, from the store or the disk.
  if (listedBytes !== undefined && listedBytes !== file.bytes) return "conflict";
  if (listedBytes === undefined && !apply) return "would-copy";
  const data = await readLocal(file);
  const local: Digest = { bytes: data.length, sha256: sha256(data) };
  if (listedBytes !== undefined) {
    const same = await storedMatches(remote, orgId, target, local);
    if (same !== null) return same ? "present" : "conflict";
    // Listed a moment ago and gone now: treat it as never there.
    if (!apply) return "would-copy";
  }
  return copyOne(remote, orgId, file, target, data, local);
}

/** The --apply copy: create-only with the sha256 recorded, then the disk re-check, then read back and compare. */
async function copyOne(remote: WorkspaceFiles, orgId: string, file: CollectedFile, target: Target, data: Buffer, local: Digest): Promise<Outcome> {
  try {
    await remote.put(orgId, target.area, target.relative, data, { createOnly: true, sha256: local.sha256 });
  } catch (error) {
    // Written by the app (or another run) since the list: compare instead of overwriting.
    if (!(error instanceof ObjectExistsError)) throw error;
    return (await storedMatches(remote, orgId, target, local)) ? "present" : "conflict";
  }
  if (!(await stillOnDisk(file))) {
    // Deleted by the app while we copied it: the store must not keep what the workspace deleted.
    await remote.remove(orgId, target.area, target.relative);
    return "vanished";
  }
  const stored = await remoteDigest(remote, orgId, target);
  if (!stored || stored.bytes !== local.bytes || stored.sha256 !== local.sha256) {
    await remote.remove(orgId, target.area, target.relative).catch(() => undefined);
    throw Object.assign(new Error("The stored copy did not match the disk file."), { code: "VERIFY_MISMATCH" });
  }
  return "copied";
}

/** Copies (or, without `apply`, counts) one workspace's disk files into the store. One file failing never stops the rest. */
export async function migrateWorkspaceFiles(input: {
  orgId: string;
  refs: WorkspaceFileRefs;
  trees: StorageTrees;
  remote: WorkspaceFiles;
  apply: boolean;
}): Promise<StorageMigrationReport> {
  const report: StorageMigrationReport = { copied: 0, present: 0, wouldCopy: 0, conflicts: [], failed: [], skipped: [], bytes: 0 };
  // Disk only: the point is what is NOT in the store yet.
  const collected = await collectWorkspaceFiles(input.orgId, input.refs, input.trees, null);
  // One listing of what is already stored, by `<area>/<relative>`: a re-run decides most files from it.
  const listed = new Map((await input.remote.list(input.orgId)).map((o) => [`${o.area}/${o.relative}`, o.bytes]));
  const seen = new Set<string>();
  for (const file of collected.files) {
    const target = remoteTargetForArchivePath(input.orgId, file.archivePath);
    if (!target) {
      report.skipped.push({ path: file.archivePath, reason: "no-live-key" });
      continue;
    }
    const logical = `${target.area}/${target.relative}`;
    if (seen.has(logical)) continue;
    seen.add(logical);
    try {
      const outcome = await migrateOne(input.remote, input.orgId, file, target, listed.get(logical), input.apply);
      if (outcome === "copied") {
        report.copied += 1;
        report.bytes += file.bytes;
      } else if (outcome === "present") report.present += 1;
      else if (outcome === "would-copy") {
        report.wouldCopy += 1;
        report.bytes += file.bytes;
      } else if (outcome === "vanished") report.skipped.push({ path: file.archivePath, reason: "vanished" });
      else report.conflicts.push(file.archivePath);
    } catch (error) {
      report.failed.push({ path: file.archivePath, code: errorCodeOf(error) });
    }
  }
  return report;
}

/** 0 nothing left to do, 1 a failure or conflict anywhere, 3 a dry run with files to copy (2 is a bad argument, in the script). */
export function storageMigrateExitCode(reports: StorageMigrationReport[], failedOrgs: number): number {
  if (failedOrgs > 0 || reports.some((r) => r.failed.length > 0 || r.conflicts.length > 0)) return 1;
  return reports.some((r) => r.wouldCopy > 0) ? 3 : 0;
}

/** Lines for one workspace: counts, archive paths and error codes only, never file contents or keys' bucket. */
export function formatStorageMigrationReport(slug: string, report: StorageMigrationReport, apply: boolean): string[] {
  const mb = (report.bytes / 1_048_576).toFixed(1);
  const lines = [
    apply
      ? `${slug}: ${report.copied} copied (${mb} MB), ${report.present} already there, ${report.conflicts.length} conflict(s), ${report.failed.length} failed, ${report.skipped.length} skipped`
      : `${slug}: ${report.wouldCopy} to copy (${mb} MB), ${report.present} already there, ${report.conflicts.length} conflict(s), ${report.failed.length} failed, ${report.skipped.length} skipped`
  ];
  for (const path of report.conflicts) lines.push(`  CONFLICT ${path} (the stored copy differs; left alone)`);
  for (const failure of report.failed) lines.push(`  FAILED ${failure.path} (${failure.code})`);
  for (const skip of report.skipped) {
    lines.push(skip.reason === "vanished" ? `  skipped ${skip.path} (deleted from the disk while it was being copied; removed from the store again)` : `  skipped ${skip.path} (no live key reads it)`);
  }
  return lines;
}
