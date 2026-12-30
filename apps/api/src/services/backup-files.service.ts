/**
 * WHAT: the files half of a managed backup (storage phase A). After `backup.service.ts#runBackup`
 * stores a workspace's database dump, this builds `<dump key without .sql>.files.tar.gz` holding that
 * workspace's uploaded files and a `manifest.json` (path, bytes and sha256 per file), and puts it
 * through the same destination adapter. A test restore reads it back through `verifyFilesArchive`.
 *
 * WHAT IS IN IT:
 *  - HR documents, `<hr dir>/<orgId>/`, byte for byte. They are already encrypted with per-file keys
 *    wrapped by HR_DATA_KEYS; nothing here decrypts them, and the key ring is never included.
 *  - Ticket, timesheet, leave, requirements and email-intake files: `<documents>/<orgId>/` in every
 *    documents directory `documentReadDirs()` lists (the legacy root too, after a relocation), plus
 *    the pre-org flat files this workspace's attachment rows name.
 *  - Files of Buddy Chat, `<buddy dir>/<orgId>/`, in the encrypted parts they are stored in. When everything together is over the size limit, they
 *    are left out before anything else is, and the manifest says so.
 *  - The avatars this workspace's users point at, and the workspace logo.
 *  - NOT face imagery. It is stored unencrypted, and a destination can be a third party's drive. The
 *    manifest says so, so nobody restoring from it wonders where it went.
 *
 * TENANT ISOLATION IS THE MAIN RISK. Every tree is shared by every workspace on the host, so a file
 * is included only when its membership is PROVED: an org-id path segment equal to this workspace's
 * id, or a row in this workspace's own database naming it. No shared directory is ever swept. No
 * symlink is ever followed (every path component is lstat'ed, and files are opened O_NOFOLLOW
 * where the platform has it). The face and staging (`incoming/`) trees are refused wherever they sit.
 *
 * STREAMED, NEVER BUFFERED. The archive is written to a temp file a block at a time
 * (utils/tar-archive.ts) and handed to the adapter as a path.
 *
 * REMOTE STORE (storage phase C). With STORAGE_DRIVER=s3|azure the workspace's objects are listed once
 * under its own `<orgId>/` prefix (the prefix is the membership proof) and archived under the same paths
 * as their disk equivalents; a disk copy of the same file is skipped, so nothing is archived or counted
 * twice. Each object is downloaded to a temp file before it is archived. On the local driver none of
 * this runs.
 */
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { getTenantClient } from "../config/prisma.js";
import { avatarsDir, brandingDir, buddyFilesDir, documentReadDirs, faceDir, hrDocumentsDir, isOrgSegment, resolveWithin, stagingDir } from "../config/storage-paths.js";
import { pipeline } from "node:stream/promises";
import { createTarGzWriter, extractTarGz, TarEntrySkipped, type ArchivedFile, type TarGzWriter } from "../utils/tar-archive.js";
import { remoteFileStore, type FileArea, type WorkspaceFiles, type WorkspaceObject } from "./file-store/file-store.js";

/* ------------------------------------------------------------------------------------------ */
/* Shapes                                                                                      */
/* ------------------------------------------------------------------------------------------ */

/** Where each tree is. Injected so tests never touch the real upload directories or a developer's .env. */
export interface StorageTrees {
  /** documentReadDirs(): the configured documents directory, then the legacy root if relocated. */
  documents: string[];
  avatars: string;
  branding: string;
  hr: string;
  /** Files of Buddy Chat. Left out by callers that do not back up or move them. */
  buddy?: string;
  face: string;
  staging: string;
}

export function defaultStorageTrees(): StorageTrees {
  return { documents: documentReadDirs(), avatars: avatarsDir(), branding: brandingDir(), hr: hrDocumentsDir(), buddy: buddyFilesDir(), face: faceDir(), staging: stagingDir() };
}

export interface DocumentRef {
  url: string;
  storageKey: string | null;
}

/** The rows in ONE workspace's database that name a file outside an org-segmented directory. */
export interface WorkspaceFileRefs {
  /** Only legacy (pre-org, flat) attachment rows; org-segmented ones are covered by the directory. */
  documents: DocumentRef[];
  avatarUrls: string[];
  logoFile: string | null;
  /**
   * Set only by the storage meter (`readCountedFileRefs`): the names in `<documents>/<orgId>/` that a
   * live row points at. When set, only those files of the org directory are collected, so a file no row
   * reaches any more (a deleted attachment, a failed multi-file upload) stops counting. Unset, as for a
   * backup, the whole org directory is collected.
   */
  orgDocumentNames?: ReadonlySet<string>;
}

export interface CollectedFile {
  archivePath: string;
  /** "" for a file in the remote store (storage phase C); `remote` names it instead. */
  absolutePath: string;
  bytes: number;
  remote?: { area: FileArea; relative: string };
}

export type SkipReason = "symlink" | "not-a-file" | "private-tree" | "outside-tree" | "unsafe-name" | "unreadable";

export interface CollectedFiles {
  files: CollectedFile[];
  /** Archive paths a row named that the disk does not have. Counted, never fatal. */
  missing: string[];
  skipped: Array<{ path: string; reason: SkipReason }>;
}

export interface ManifestFile {
  path: string;
  bytes: number;
  sha256: string;
}

export const FILES_MANIFEST_FORMAT = "timesphere-files/1";

const FACE_EXCLUDED_NOTE =
  "Face imagery is never included: it is stored unencrypted on the server, and a backup destination can be a third party's drive.";
const BUDDY_KEYS_NOTE = "Files of Buddy Chat are included as stored (encrypted). Their keys are in the database backup, and BUDDY_DATA_KEYS is never included.";
const BUDDY_LEFT_OUT = "Files of Buddy Chat were left out: with them the archive would be over BACKUP_FILES_MAX_MB. Raise it, or back up STORAGE_BUDDY_DIR yourself.";
const HR_KEYS_NOTE = "HR documents are included as stored (encrypted). HR_DATA_KEYS is never included; restore it from your own copy, or the HR files cannot be read.";
/** A manifest bigger than this is not one we wrote (it would describe millions of files). */
const MAX_MANIFEST_BYTES = 64 * 1024 * 1024;
const REF_PAGE = 2000;

const treeLabel = (index: number) => (index === 0 ? "documents" : "documents-legacy");

/** `acme/acme-<stamp>.sql` → `acme/acme-<stamp>.files.tar.gz`: always beside its dump, in every adapter's key space. */
export function filesArchiveKey(dumpObjectKey: string): string {
  return `${dumpObjectKey.endsWith(".sql") ? dumpObjectKey.slice(0, -4) : dumpObjectKey}.files.tar.gz`;
}

/* ------------------------------------------------------------------------------------------ */
/* Which rows name which files                                                                 */
/* ------------------------------------------------------------------------------------------ */

const isFlatName = (name: string) => name.length > 0 && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\") && !name.includes("\0");

function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * The on-disk names a LEGACY (flat, pre-org) attachment row may have, in the order to try them; empty
 * for an org-segmented row, which the org directory already covers, and for anything that is not a
 * plain `/uploads/<name>`. `.gz` is the twin a gzipped upload has on disk. Pure.
 */
export function legacyDocumentNames(ref: DocumentRef): string[] {
  const names: string[] = [];
  const add = (name: string | null) => {
    if (name !== null && isFlatName(name) && !names.includes(name)) names.push(name);
  };
  const fromUrl = ref.url.startsWith("/uploads/") ? decoded(ref.url.slice("/uploads/".length)) : null;
  // An org-segmented URL is never a legacy file, whatever its storage key says.
  if (fromUrl !== null && !isFlatName(fromUrl)) return [];
  if (ref.storageKey) add(ref.storageKey);
  if (fromUrl !== null) {
    add(fromUrl);
    add(`${fromUrl}.gz`);
  }
  return names;
}

/**
 * The on-disk names in `<documents>/<orgId>/` an org-segmented row may have: its storage key's name, the
 * URL's name decoded and raw (email intake wrote the disk name into the URL unencoded), and the `.gz` twin
 * a gzipped upload has on disk. Empty for another workspace's row and for a legacy flat one. Pure.
 */
export function orgDocumentNames(orgId: string, ref: DocumentRef): string[] {
  const names: string[] = [];
  const add = (name: string | null) => {
    if (name !== null && isFlatName(name) && !names.includes(name)) names.push(name);
  };
  const keyPrefix = `${orgId}/`;
  if (ref.storageKey?.startsWith(keyPrefix)) add(ref.storageKey.slice(keyPrefix.length));
  const urlPrefix = `/uploads/${orgId}/`;
  if (ref.url.startsWith(urlPrefix)) {
    const raw = ref.url.slice(urlPrefix.length);
    const fromUrl = decoded(raw);
    add(fromUrl);
    if (fromUrl !== null) add(`${fromUrl}.gz`);
    add(raw);
  }
  return names;
}

type Paging = { orderBy: { id: "asc" }; take: number; cursor?: { id: string }; skip?: number };

/** Every row a keyset-paged query returns, a page at a time, so a large table is never loaded whole. */
async function eachRow<T extends { id: string }>(page: (paging: Paging) => Promise<T[]>, visit: (row: T) => void): Promise<void> {
  let cursor: string | undefined;
  for (;;) {
    const rows = await page({ orderBy: { id: "asc" }, take: REF_PAGE, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) });
    if (rows.length === 0) return;
    rows.forEach(visit);
    cursor = rows.at(-1)!.id;
  }
}

const DOCUMENT_SELECT = { id: true, url: true, storageKey: true } as const;
type DocumentRow = DocumentRef & { id: string };

async function readAvatarsAndLogo(client: PrismaClient): Promise<Pick<WorkspaceFileRefs, "avatarUrls" | "logoFile">> {
  const users = await client.user.findMany({ where: { avatarUrl: { not: null } }, select: { avatarUrl: true } });
  const branding = await client.workspaceBranding.findFirst({ where: { id: "global" }, select: { logoFile: true } });
  return {
    avatarUrls: users.map((u) => u.avatarUrl).filter((url): url is string => typeof url === "string"),
    logoFile: branding?.logoFile ?? null
  };
}

/** Reads the file references from ONE workspace's own database, paging so a large table is never loaded whole. */
export async function readWorkspaceFileRefs(client: PrismaClient): Promise<WorkspaceFileRefs> {
  const documents: DocumentRef[] = [];
  const keepLegacy = (row: DocumentRef) => {
    if (legacyDocumentNames(row).length > 0) documents.push({ url: row.url, storageKey: row.storageKey });
  };
  await eachRow<DocumentRow>((paging) => client.attachment.findMany({ ...paging, select: DOCUMENT_SELECT }), keepLegacy);
  await eachRow<DocumentRow>((paging) => client.ticketAttachment.findMany({ ...paging, select: DOCUMENT_SELECT }), keepLegacy);
  return { documents, ...(await readAvatarsAndLogo(client)) };
}

/**
 * The storage meter's references (storage-quota.service.ts). Unlike a backup's, only LIVE rows count: an
 * attachment whose timesheet or ticket is deleted, or a row that is gone, no longer holds space, even though
 * its file stays on disk (and in backups). Also returns `orgDocumentNames`, so the org directory is counted
 * by what the rows reach: timesheet and ticket attachments (email intake's included), leave documents and
 * Requirements Studio source files.
 */
export async function readCountedFileRefs(client: PrismaClient, orgId: string): Promise<WorkspaceFileRefs & { orgDocumentNames: Set<string> }> {
  const documents: DocumentRef[] = [];
  const names = new Set<string>();
  const keep = (ref: DocumentRef) => {
    if (legacyDocumentNames(ref).length > 0) documents.push({ url: ref.url, storageKey: ref.storageKey });
    for (const name of orgDocumentNames(orgId, ref)) names.add(name);
  };
  await eachRow<DocumentRow>((paging) => client.attachment.findMany({ ...paging, where: { timesheet: { deletedAt: null } }, select: DOCUMENT_SELECT }), keep);
  await eachRow<DocumentRow>((paging) => client.ticketAttachment.findMany({ ...paging, where: { ticket: { deletedAt: null } }, select: DOCUMENT_SELECT }), keep);
  await eachRow<{ id: string; attachmentUrl: string | null }>(
    (paging) => client.leaveRequest.findMany({ ...paging, where: { attachmentUrl: { not: null } }, select: { id: true, attachmentUrl: true } }),
    (row) => keep({ url: row.attachmentUrl ?? "", storageKey: null })
  );
  await eachRow<{ id: string; sourceDocumentPath: string | null }>(
    (paging) => client.requirementsDocument.findMany({ ...paging, where: { sourceDocumentPath: { not: null } }, select: { id: true, sourceDocumentPath: true } }),
    (row) => {
      if (row.sourceDocumentPath && isFlatName(row.sourceDocumentPath)) names.add(row.sourceDocumentPath);
    }
  );
  return { documents, ...(await readAvatarsAndLogo(client)), orgDocumentNames: names };
}

/* ------------------------------------------------------------------------------------------ */
/* Collecting the files                                                                        */
/* ------------------------------------------------------------------------------------------ */

function isSameOrInside(target: string, dir: string): boolean {
  const relative = path.relative(path.resolve(dir), path.resolve(target));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function lstatOrNull(target: string): Promise<import("node:fs").Stats | null | "unreadable"> {
  try {
    return await fs.lstat(target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? null : "unreadable";
  }
}

type Probe = { kind: "file"; absolutePath: string; bytes: number } | { kind: "missing" } | { kind: SkipReason };

/** Follows `segments` under `root` one lstat at a time: any link on the way, and the file is refused. */
async function probeChain(root: string, segments: string[]): Promise<Probe> {
  let current = root;
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]);
    const stat = await lstatOrNull(current);
    if (stat === null) return { kind: "missing" };
    if (stat === "unreadable") return { kind: "unreadable" };
    if (stat.isSymbolicLink()) return { kind: "symlink" };
    const last = i === segments.length - 1;
    if (last) return stat.isFile() ? { kind: "file", absolutePath: current, bytes: stat.size } : { kind: "not-a-file" };
    if (!stat.isDirectory()) return { kind: "missing" };
  }
  return { kind: "missing" };
}

/** Whether a file met in an org-directory walk is collected, by its name and its archive path. */
type AcceptName = (name: string, archivePath: string) => boolean;

class Collector {
  readonly result: CollectedFiles = { files: [], missing: [], skipped: [] };
  private readonly seen = new Set<string>();

  constructor(
    readonly orgId: string,
    readonly trees: StorageTrees
  ) {}

  /** Face and staging are refused everywhere; the documents walk also stays out of the other trees. */
  isPrivate(absolutePath: string, alsoExclude: string[] = []): boolean {
    return [this.trees.face, this.trees.staging, ...alsoExclude].some((dir) => isSameOrInside(absolutePath, dir));
  }

  add(archivePath: string, absolutePath: string, bytes: number, remote?: CollectedFile["remote"]): void {
    if (this.seen.has(archivePath)) return;
    this.seen.add(archivePath);
    this.result.files.push({ archivePath, absolutePath, bytes, ...(remote ? { remote } : {}) });
  }

  skip(archivePath: string, reason: SkipReason): void {
    this.result.skipped.push({ path: archivePath, reason });
  }

  /** Walk `<root>/<orgId>/` — the org segment IS the membership proof — without following any link. */
  async walkOrgDirectory(root: string, label: string, alsoExclude: string[], acceptName: AcceptName = () => true): Promise<void> {
    const orgDir = path.join(root, this.orgId);
    const stat = await lstatOrNull(orgDir);
    if (stat === null) return;
    if (stat === "unreadable") return this.skip(`${label}/${this.orgId}`, "unreadable");
    if (stat.isSymbolicLink()) return this.skip(`${label}/${this.orgId}`, "symlink");
    if (!stat.isDirectory()) return;
    await this.walk(orgDir, `${label}/${this.orgId}`, alsoExclude, acceptName);
  }

  private async walk(dir: string, archivePrefix: string, alsoExclude: string[], acceptName: AcceptName): Promise<void> {
    const names = await fs.readdir(dir).catch(() => null);
    if (names === null) return this.skip(archivePrefix, "unreadable");
    for (const name of names.sort()) {
      const archivePath = `${archivePrefix}/${name}`;
      const full = path.join(dir, name);
      if (!isFlatName(name)) {
        this.skip(archivePath, "unsafe-name");
        continue;
      }
      if (this.isPrivate(full, alsoExclude)) {
        this.skip(archivePath, "private-tree");
        continue;
      }
      await this.visit(full, archivePath, alsoExclude, acceptName);
    }
  }

  private async visit(full: string, archivePath: string, alsoExclude: string[], acceptName: AcceptName): Promise<void> {
    const stat = await lstatOrNull(full);
    if (stat === null) return;
    if (stat === "unreadable") return this.skip(archivePath, "unreadable");
    if (stat.isSymbolicLink()) return this.skip(archivePath, "symlink");
    if (stat.isDirectory()) return this.walk(full, archivePath, alsoExclude, acceptName);
    if (!stat.isFile()) return this.skip(archivePath, "not-a-file");
    if (acceptName(path.basename(full), archivePath)) this.add(archivePath, full, stat.size);
  }

  /** One file a row names, resolved inside `root` and walked component by component. */
  async addNamed(root: string, label: string, relative: string): Promise<Probe["kind"]> {
    const resolved = resolveWithin(root, relative);
    if (!resolved || this.isPrivate(resolved)) {
      this.skip(`${label}/${relative.split(/[\\/]+/).join("/")}`, "outside-tree");
      return "outside-tree";
    }
    const segments = path.relative(path.resolve(root), resolved).split(path.sep);
    const archivePath = `${label}/${segments.join("/")}`;
    const probe = await probeChain(path.resolve(root), segments);
    if (probe.kind === "file") this.add(archivePath, probe.absolutePath, probe.bytes);
    else if (probe.kind !== "missing") this.skip(archivePath, probe.kind);
    return probe.kind;
  }

  /** A legacy flat file: the first of its candidate names found in any documents directory. */
  async addLegacyDocument(ref: DocumentRef): Promise<void> {
    const names = legacyDocumentNames(ref);
    if (names.length === 0) return;
    for (const [index, dir] of this.trees.documents.entries()) {
      if (await this.addFirstFound(dir, treeLabel(index), names)) return;
    }
    this.result.missing.push(`documents/${names[0]}`);
  }

  /** Archives (or records the refusal of) the first of `names` present in `dir`; false if none is. */
  private async addFirstFound(dir: string, label: string, names: string[]): Promise<boolean> {
    for (const name of names) {
      const probe = await probeChain(path.resolve(dir), [name]);
      if (probe.kind === "missing") continue;
      const archivePath = `${label}/${name}`;
      if (probe.kind === "file" && !this.isPrivate(probe.absolutePath)) this.add(archivePath, probe.absolutePath, probe.bytes);
      else this.skip(archivePath, probe.kind === "file" ? "private-tree" : probe.kind);
      return true;
    }
    return false;
  }
}

/**
 * The org directory of every documents tree. A backup takes all of it. The storage meter
 * (`refs.orgDocumentNames`) takes only the files live rows name, each once, from the first documents
 * directory that has it (the configured one before the legacy root, like a read).
 */
async function collectOrgDocuments(c: Collector, orgId: string, trees: StorageTrees, unclaimed: Set<string> | null, claimed: ReadonlySet<string>): Promise<void> {
  for (const [index, dir] of trees.documents.entries()) {
    const label = treeLabel(index);
    const prefix = `${label}/${orgId}/`;
    // A name the remote store already supplied is this same file's older disk copy: never twice.
    const accept: AcceptName = (name, archivePath) => {
      if (archivePath === `${prefix}${name}` && claimed.has(name)) return false;
      return unclaimed ? archivePath.startsWith(prefix) && unclaimed.delete(archivePath.slice(prefix.length)) : true;
    };
    await c.walkOrgDirectory(dir, label, [trees.hr, trees.avatars, trees.branding, ...(trees.buddy ? [trees.buddy] : [])], accept);
  }
}

/** What the remote pass took, by area, so the disk pass skips the same files' local copies. */
interface RemoteClaims {
  documents: Set<string>;
  avatars: Set<string>;
  branding: Set<string>;
  hr: Set<string>;
  buddy: Set<string>;
}

const noClaims = (): RemoteClaims => ({ documents: new Set(), avatars: new Set(), branding: new Set(), hr: new Set(), buddy: new Set() });

/** Where a listed HR or documents object goes in the archive, or null when it is not taken (see below). */
function remoteArchivePath(orgId: string, object: WorkspaceObject, legacyNames: ReadonlySet<string>, unclaimed: Set<string> | null): string | null {
  if (object.area === "hr") return object.relative.includes(".tmp-") ? null : `hr/${orgId}/${object.relative}`;
  // Not for the meter (`unclaimed`): it asks the database, which also knows what is reserved.
  if (object.area === "buddy") return unclaimed ? null : `buddy/${orgId}/${object.relative}`;
  if (object.area !== "documents") return null;
  if (legacyNames.has(object.relative)) return `documents/${object.relative}`;
  return !unclaimed || unclaimed.delete(object.relative) ? `documents/${orgId}/${object.relative}` : null;
}

/** The avatars and logo rows name, from disk, unless the remote pass already took them. */
async function collectLocalAvatarsAndLogo(c: Collector, refs: WorkspaceFileRefs, trees: StorageTrees, claimed: RemoteClaims): Promise<void> {
  for (const url of refs.avatarUrls) {
    const prefix = "/uploads/avatars/";
    const relative = url.startsWith(prefix) ? decoded(url.slice(prefix.length)) : null;
    if (relative === null || claimed.avatars.has(relative)) continue;
    if ((await c.addNamed(trees.avatars, "avatars", relative)) === "missing") c.result.missing.push(`avatars/${relative}`);
  }
  if (refs.logoFile && !claimed.branding.has(path.basename(refs.logoFile))) {
    const name = path.basename(refs.logoFile);
    if ((await c.addNamed(trees.branding, "branding", name)) === "missing") c.result.missing.push(`branding/${name}`);
  }
}

/**
 * STORAGE PHASE C. The workspace's objects in the remote store, listed ONCE under `<orgId>/` (the prefix is
 * the membership proof, as the org directory is on disk), mapped onto the archive paths the disk layout
 * uses so a restore by hand is the same either way: documents → `documents/<orgId>/<name>` (a migrated
 * legacy flat file → `documents/<name>`), avatars → `avatars/<rel>`, logo → `branding/<name>`, HR →
 * `hr/<orgId>/<name>`. Avatars and the logo are taken only when a row names them, and the meter's
 * `orgDocumentNames` still limits documents to what live rows reach, exactly like the disk pass.
 */
async function collectRemoteFiles(c: Collector, orgId: string, refs: WorkspaceFileRefs, remote: WorkspaceFiles, unclaimed: Set<string> | null): Promise<RemoteClaims> {
  const claims = noClaims();
  const objects = new Map<string, WorkspaceObject>();
  for (const object of await remote.list(orgId)) objects.set(`${object.area}/${object.relative}`, object);
  const take = (archivePath: string, object: WorkspaceObject) => {
    c.add(archivePath, "", object.bytes, { area: object.area, relative: object.relative });
    claims[object.area].add(object.relative);
  };

  const legacyNames = new Set(refs.documents.flatMap((ref) => legacyDocumentNames(ref)));
  for (const object of objects.values()) {
    const archivePath = remoteArchivePath(orgId, object, legacyNames, unclaimed);
    if (archivePath) take(archivePath, object);
  }
  for (const url of refs.avatarUrls) {
    const relative = url.startsWith("/uploads/avatars/") ? decoded(url.slice("/uploads/avatars/".length)) : null;
    const object = relative === null ? undefined : objects.get(`avatars/${relative}`);
    if (object) take(`avatars/${object.relative}`, object);
  }
  const logo = refs.logoFile ? objects.get(`branding/${path.basename(refs.logoFile)}`) : undefined;
  if (logo) take(`branding/${logo.relative}`, logo);
  return claims;
}

/**
 * Every file of `orgId` the archive should hold, each with the proof of membership the header names.
 * Never follows a link, never lists a directory that is not `<tree>/<orgId>`.
 */
export async function collectWorkspaceFiles(
  orgId: string,
  refs: WorkspaceFileRefs,
  trees: StorageTrees,
  remote: WorkspaceFiles | null = remoteFileStore()
): Promise<CollectedFiles> {
  if (!isOrgSegment(orgId)) throw new Error("A files backup needs a UUID organization id.");
  const c = new Collector(orgId, trees);
  const unclaimed = refs.orgDocumentNames ? new Set(refs.orgDocumentNames) : null;
  // Remote first (storage phase C): after a migration every file is in both places, and the store's copy is the live one.
  const claimed = remote ? await collectRemoteFiles(c, orgId, refs, remote, unclaimed) : noClaims();

  await collectOrgDocuments(c, orgId, trees, unclaimed, claimed.documents);
  for (const ref of refs.documents) {
    if (!legacyDocumentNames(ref).some((name) => claimed.documents.has(name))) await c.addLegacyDocument(ref);
  }

  await collectLocalAvatarsAndLogo(c, refs, trees, claimed);

  // Sealed HR files only: a `<id>.bin.tmp-…` is a write in progress, not a document.
  await c.walkOrgDirectory(trees.hr, "hr", [], (name) => !name.includes(".tmp-") && !claimed.hr.has(name));
  if (trees.buddy && !unclaimed) await c.walkOrgDirectory(trees.buddy, "buddy", [], (name) => !name.startsWith(".tmp-") && !claimed.buddy.has(name));
  return c.result;
}

/* ------------------------------------------------------------------------------------------ */
/* Building and verifying the archive                                                          */
/* ------------------------------------------------------------------------------------------ */

async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

const mb = (bytes: number) => `${(bytes / 1_048_576).toFixed(1)} MB`;

export type BuiltArchive =
  | { status: "SUCCEEDED"; bytes: number; checksum: string; count: number; missing: number; note?: string }
  | { status: "TOO_LARGE"; reason: string };

/**
 * A remote file (storage phase C) is downloaded to a temp file and archived from there, so the tar
 * writer keeps its one code path (size known up front, nothing held in memory). Null when the object
 * went away between the listing and now.
 */
async function addRemoteFile(writer: TarGzWriter, file: CollectedFile, orgId: string, remote: WorkspaceFiles | null): Promise<ArchivedFile | null> {
  if (!remote || !file.remote) return null;
  const opened = await remote.open(orgId, file.remote.area, file.remote.relative);
  if (!opened) return null;
  const tmp = path.join(os.tmpdir(), `timesphere-files-obj-${randomBytes(8).toString("hex")}`);
  try {
    await pipeline(opened.stream, createWriteStream(tmp, { flags: "wx", mode: 0o600 }));
    return await writer.addFile(file.archivePath, tmp);
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function writeArchive(
  input: { orgId: string; trees: StorageTrees; outFile: string; dumpObjectKey: string; remote: WorkspaceFiles | null },
  collected: CollectedFiles,
  buddyLeftOut: boolean
): Promise<{ files: ManifestFile[]; missing: string[] }> {
  const writer = createTarGzWriter(input.outFile);
  const files: ManifestFile[] = [];
  const missing = [...collected.missing];
  try {
    for (const file of collected.files) {
      try {
        const archived = file.remote ? await addRemoteFile(writer, file, input.orgId, input.remote) : await writer.addFile(file.archivePath, file.absolutePath);
        if (archived) files.push({ path: file.archivePath, ...archived });
        else missing.push(file.archivePath);
      } catch (error) {
        // Gone (or swapped for a link) between listing and archiving: nothing was written for it.
        if (!(error instanceof TarEntrySkipped)) throw error;
        missing.push(file.archivePath);
      }
    }
    const manifest = {
      format: FILES_MANIFEST_FORMAT,
      organizationId: input.orgId,
      createdAt: new Date().toISOString(),
      dumpObjectKey: input.dumpObjectKey,
      // Where each top-level folder of this archive came from on the host, for a restore by hand.
      trees: {
        ...Object.fromEntries(input.trees.documents.map((dir, index) => [treeLabel(index), dir])),
        avatars: input.trees.avatars,
        branding: input.trees.branding,
        hr: input.trees.hr,
        ...(input.trees.buddy ? { buddy: input.trees.buddy } : {}),
        // Storage phase C: files that came from the remote store are under the same folders.
        ...(input.remote ? { remoteStore: input.remote.driver } : {})
      },
      excluded: { face: FACE_EXCLUDED_NOTE, hrDataKeys: HR_KEYS_NOTE, buddyFiles: buddyLeftOut ? BUDDY_LEFT_OUT : BUDDY_KEYS_NOTE },
      files,
      missing,
      skipped: collected.skipped
    };
    await writer.addBuffer("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
    await writer.finish();
    return { files, missing };
  } catch (error) {
    await writer.abort();
    throw error;
  }
}

/**
 * Builds the archive at `outFile` (created exclusively; the caller owns deleting it). Refuses BEFORE
 * writing when the files on disk already exceed `maxBytes`, and after, if the archive itself does.
 */
export async function buildWorkspaceFilesArchive(input: {
  orgId: string;
  refs: WorkspaceFileRefs;
  trees: StorageTrees;
  outFile: string;
  maxBytes: number;
  dumpObjectKey: string;
  /** Defaults to the process's store (null on the local driver). */
  remote?: WorkspaceFiles | null;
}): Promise<BuiltArchive> {
  const remote = input.remote === undefined ? remoteFileStore() : input.remote;
  const found = await collectWorkspaceFiles(input.orgId, input.refs, input.trees, remote);
  const sum = (files: CollectedFile[]) => files.reduce((bytes, f) => bytes + f.bytes, 0);
  // Chats can hold far more than everything else: they must not cost the workspace the backup of its documents.
  const others = found.files.filter((f) => !f.archivePath.startsWith("buddy/"));
  const buddyLeftOut = others.length < found.files.length && sum(found.files) > input.maxBytes;
  const collected = buddyLeftOut ? { ...found, files: others } : found;
  const total = sum(collected.files);
  const tooLarge = (bytes: number): BuiltArchive => ({
    status: "TOO_LARGE",
    reason: `The workspace's files come to ${mb(bytes)}, over the BACKUP_FILES_MAX_MB cap of ${mb(input.maxBytes)}. The database was backed up; the files were not.`
  });
  if (total > input.maxBytes) return tooLarge(total);

  let written: { files: ManifestFile[]; missing: string[] };
  try {
    written = await writeArchive({ ...input, remote }, collected, buddyLeftOut);
  } catch (error) {
    await fs.rm(input.outFile, { force: true }).catch(() => undefined);
    throw error;
  }
  const stat = await fs.stat(input.outFile);
  if (stat.size > input.maxBytes) {
    await fs.rm(input.outFile, { force: true }).catch(() => undefined);
    return tooLarge(stat.size);
  }
  return { status: "SUCCEEDED", bytes: stat.size, checksum: await sha256File(input.outFile), count: written.files.length, missing: written.missing.length, ...(buddyLeftOut ? { note: BUDDY_LEFT_OUT } : {}) };
}

function parseManifest(raw: string): { files: ManifestFile[] } {
  const parsed: unknown = JSON.parse(raw);
  const files = (parsed as { files?: unknown })?.files;
  const valid =
    (parsed as { format?: unknown })?.format === FILES_MANIFEST_FORMAT &&
    Array.isArray(files) &&
    files.every((f) => f && typeof f.path === "string" && typeof f.sha256 === "string" && typeof f.bytes === "number");
  if (!valid) throw new Error("The files archive's manifest is not one this version wrote.");
  return { files: files as ManifestFile[] };
}

/**
 * The test restore's check for files: the archive is the one recorded (outer sha256), it extracts
 * safely (utils/tar-archive.ts refuses absolute paths, `..` and links), and every file matches its
 * manifest hash with nothing extra. `scratchDir` is created here and ALWAYS removed.
 */
export async function verifyFilesArchive(archiveFile: string, expectedChecksum: string, scratchDir: string, opts: { maxTotalBytes?: number } = {}): Promise<{ count: number; bytes: number }> {
  const actual = await sha256File(archiveFile);
  if (actual !== expectedChecksum) {
    throw new Error(`Checksum mismatch — the stored files archive is not the one that was written (expected ${expectedChecksum.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`);
  }
  await fs.mkdir(scratchDir, { recursive: true });
  try {
    const entries = await extractTarGz(archiveFile, scratchDir, opts);
    const manifestEntry = entries.find((e) => e.path === "manifest.json");
    if (!manifestEntry) throw new Error("The files archive has no manifest.");
    if (manifestEntry.bytes > MAX_MANIFEST_BYTES) throw new Error("The files archive's manifest is too large to be ours.");
    const manifest = parseManifest(await fs.readFile(path.join(scratchDir, "manifest.json"), "utf8"));

    const extracted = new Map(entries.filter((e) => e.path !== "manifest.json").map((e) => [e.path, e]));
    let bytes = 0;
    for (const file of manifest.files) {
      const got = extracted.get(file.path);
      if (!got) throw new Error(`${file.path} is in the manifest but missing from the files archive.`);
      if (got.sha256 !== file.sha256 || got.bytes !== file.bytes) throw new Error(`${file.path} does not match its manifest hash.`);
      extracted.delete(file.path);
      bytes += got.bytes;
    }
    if (extracted.size > 0) throw new Error(`The files archive holds ${extracted.size} file(s) its manifest does not list.`);
    return { count: manifest.files.length, bytes };
  } finally {
    await fs.rm(scratchDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------------------------------ */
/* The step runBackup calls                                                                    */
/* ------------------------------------------------------------------------------------------ */

/** What `metadata.files` on a backup run records. */
export type FilesOutcome =
  /** `note`: something was left out on purpose, and administrators must hear of it. */
  | { status: "SUCCEEDED"; objectKey: string; bytes: number; checksum: string; count: number; missing: number; note?: string }
  | { status: "FAILED" | "TOO_LARGE" | "SKIPPED"; reason: string };

/** The slice of a destination adapter this needs. */
export interface FilesArchiveTarget {
  put(object: { key: string; filePath: string; bytes: number; contentType?: string }): Promise<unknown>;
  remove(key: string): Promise<void>;
}

/**
 * Build the archive for one workspace and store it beside its dump. NEVER THROWS: the dump is the
 * primary artefact and is already stored, so every failure comes back as an outcome to record.
 */
export async function backUpWorkspaceFiles(input: {
  orgId: string;
  dsn: string;
  dumpObjectKey: string;
  target: FilesArchiveTarget;
  maxBytes: number;
  trees?: StorageTrees;
}): Promise<FilesOutcome> {
  const tmp = path.join(os.tmpdir(), `timesphere-files-${input.orgId}-${randomBytes(6).toString("hex")}.tar.gz`);
  const key = filesArchiveKey(input.dumpObjectKey);
  try {
    // Outside any request: the same cached tenant client a worker uses (billing-sync.service.ts).
    const client = await getTenantClient(input.orgId, input.dsn);
    const refs = await readWorkspaceFileRefs(client);
    const built = await buildWorkspaceFilesArchive({ orgId: input.orgId, refs, trees: input.trees ?? defaultStorageTrees(), outFile: tmp, maxBytes: input.maxBytes, dumpObjectKey: input.dumpObjectKey });
    if (built.status === "TOO_LARGE") return built;
    try {
      await input.target.put({ key, filePath: tmp, bytes: built.bytes, contentType: "application/gzip" });
    } catch (error) {
      // A partial object would never be pruned: no run records it.
      await input.target.remove(key).catch(() => undefined);
      throw error;
    }
    return { status: "SUCCEEDED", objectKey: key, bytes: built.bytes, checksum: built.checksum, count: built.count, missing: built.missing, ...(built.note === undefined ? {} : { note: built.note }) };
  } catch (error) {
    return { status: "FAILED", reason: ((error as Error).message || "The files archive could not be written.").slice(0, 500) };
  } finally {
    await fs.rm(tmp, { force: true }).catch(() => undefined);
  }
}

/**
 * `metadata.files` as stored on a run: an outcome, RUNNING while the archive is being built (or for
 * good, if the process died then), and with `objectKey: null` + `prunedAt` once retention removed it.
 */
export type StoredFilesOutcome =
  | { status: "SUCCEEDED"; objectKey: string | null; bytes: number; checksum: string; count: number; missing: number; note?: string; prunedAt?: string }
  | { status: "FAILED" | "TOO_LARGE" | "SKIPPED"; reason: string; prunedAt?: string }
  | { status: "RUNNING"; prunedAt?: string };

/** `metadata.files` from a run's JSON, or null for a run made before files were backed up. */
export function filesOutcomeOf(metadata: unknown): StoredFilesOutcome | null {
  const files = (metadata as { files?: unknown } | null)?.files;
  if (!files || typeof files !== "object" || typeof (files as { status?: unknown }).status !== "string") return null;
  return files as StoredFilesOutcome;
}
