/**
 * WHAT: the snapshots the retention programme takes before it drops a workspace — listing them,
 * reading one back, restoring one, and deleting one.
 *
 * WHY THIS EXISTS. 3.12.0 shipped the snapshot (a best-effort `mysqldump` into
 * `PlatformRetentionSettings.snapshotDir`) and nothing else: no way to see what had been captured,
 * no way to get a file back to a customer who changed their mind, no way to restore, and no policy
 * on the snapshots themselves — so a directory of `.sql` files grew forever and nobody could say
 * what was in it. A backup you cannot list or restore is not a backup; it is a file.
 *
 * THE SAFETY RULES, because this module can both read and write whole databases:
 *
 * 1. THE DIRECTORY IS THE BOUNDARY, AND THE ROOT BOUNDS THE DIRECTORY. The configured `snapshotDir`
 *    must resolve (by realpath) inside SNAPSHOT_ROOT — see snapshot-root.ts for why a console user
 *    could otherwise point it at the uploads volume or an `.env`. Within it, the id in the API is a
 *    file NAME, never a path; it must have the snapshot writer's `<slug>-<timestamp>.sql` shape, be
 *    an entry of the listing, and be a regular file that really lives there.
 * 2. RESTORE NEVER OVERWRITES A LIVE WORKSPACE. It refuses unless the target organisation has no
 *    `OrgDatabase` row — i.e. it was deleted under the policy, or never provisioned. Restoring on
 *    top of a running tenant is the one mistake nobody recovers from, so it is not reachable.
 * 3. THE DUMP IS PIPED, NOT INTERPOLATED. `mysql` reads the file on stdin; nothing from the file
 *    ever becomes part of a shell command, and the database name is validated against `^\w{1,64}$`
 *    before it appears in a `CREATE DATABASE`.
 * 4. CREDENTIALS TRAVEL IN THE ENVIRONMENT (`MYSQL_PWD`), never on the command line, where `ps`
 *    would show them to every user on the host.
 *
 * WHAT IT DOES NOT DO, deliberately: it does not schedule backups of LIVE workspaces. That is a
 * platform-operations job for the database itself (see docs/NEW_ORGANIZATION_SETUP.md § 7), and a
 * per-tenant `mysqldump` loop from inside the app would be a worse version of it that competes with
 * the real one for I/O.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { PrismaClient as ControlPrismaClient } from "../generated/control-client/index.js";
import { controlPrisma } from "../config/control-prisma.js";
import { env } from "../config/env.js";
import { tenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { encryptSecret } from "../utils/encryption.js";
import { errorCodeOf } from "../utils/error-code.js";
import { clearAfterRestore, noteRestore } from "./buddy/private/after-restore.js";
import { reclaimAfterRestore } from "./company-domain-claims.service.js";
import { NOBODY_KNOWN, noteSignIn } from "./sign-in-people.js";
import { getRetentionSettings } from "./retention.service.js";
import { platformAudit } from "./platform-audit.service.js";
import { isRegularFileInside, resolveSnapshotDir } from "./snapshot-root.js";
import { mysqlAdapter } from "../utils/prisma-adapter.js";

const SAFE_DB_NAME = /^\w{1,64}$/;
/** `<slug>-<iso timestamp>.sql`, which is what `snapshotDatabase` writes. */
export const SNAPSHOT_NAME = /^(?<slug>[a-z0-9][a-z0-9-]*)-(?<stamp>\d{4}-\d{2}-\d{2}T[\d-]+Z?)\.sql$/i;

export interface SnapshotFile {
  /** The file name. The API's id — never a path. */
  id: string;
  /** The workspace slug parsed out of the name, or null if the file was not written by us. */
  slug: string | null;
  /** Whether an organization with that slug still exists in the control plane. */
  organizationId: string | null;
  organizationName: string | null;
  /** True when that organization currently has NO database — i.e. this snapshot is restorable. */
  restorable: boolean;
  bytes: number;
  createdAt: string;
  modifiedAt: string;
}

export interface SnapshotListing {
  configured: boolean;
  directory: string | null;
  /** Why the listing is empty, when it is empty for a reason worth stating. */
  problem: string | null;
  totalBytes: number;
  files: SnapshotFile[];
  /** Whether the host has the binaries each operation needs, probed once per call. */
  tools: { mysqldump: boolean; mysql: boolean; mysqldumpPath: string; mysqlPath: string };
}

const mysqldumpBinary = () => process.env.MYSQLDUMP_PATH || "mysqldump";
const mysqlBinary = () => process.env.MYSQL_PATH || "mysql";

/** `--version` is the only honest probe: a binary on PATH that cannot run is not present. */
function probe(binary: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(binary, ["--version"], { stdio: "ignore" });
    child.on("error", () => resolve(false));
    child.on("close", (code) => resolve(code === 0));
  });
}

async function resolveDirectory(): Promise<{ dir: string | null; problem: string | null }> {
  const settings = await getRetentionSettings();
  if (!settings.snapshotDir) return { dir: null, problem: "No snapshot directory is configured — set one under Trial retention → The policy." };
  let dir: string;
  try {
    // RULE 1 is re-checked on every read, not only when the setting is saved: a value saved before
    // SNAPSHOT_ROOT existed, or a root that has since moved, must not keep serving files.
    dir = await resolveSnapshotDir(settings.snapshotDir);
  } catch (error) {
    return { dir: null, problem: (error as Error).message };
  }
  if (!fs.existsSync(dir)) return { dir, problem: `${dir} does not exist yet. It is created the first time a snapshot is taken.` };
  return { dir, problem: null };
}

/**
 * Resolve a caller-supplied file NAME inside the snapshot directory, refusing anything that is not a
 * snapshot. Three conditions, all required:
 *  - the name has the `<slug>-<timestamp>.sql` shape `snapshotDatabase` writes — so a `.env`, a key
 *    or an attachment sitting in the same directory is not a "snapshot" whatever the listing says;
 *  - it is an entry of the directory, so a path cannot be smuggled in as a name;
 *  - it is a REGULAR file whose real location is inside the directory — not a symlink to elsewhere.
 * Every refusal is the same 404, so the endpoint does not confirm which other files exist.
 */
async function resolveFile(id: string): Promise<{ dir: string; full: string }> {
  const { dir, problem } = await resolveDirectory();
  if (!dir) throw new AppError(409, problem ?? "No snapshot directory is configured.");
  if (problem) throw new AppError(404, problem);
  const notFound = () => new AppError(404, "No snapshot by that name.");
  if (!SNAPSHOT_NAME.test(id)) throw notFound();
  const entries = await fsp.readdir(dir);
  if (!entries.includes(id)) throw notFound();
  const full = path.resolve(dir, id);
  if (!(await isRegularFileInside(dir, full))) throw notFound();
  return { dir, full };
}

export async function listSnapshots(): Promise<SnapshotListing> {
  const [{ dir, problem }, mysqldump, mysql] = await Promise.all([resolveDirectory(), probe(mysqldumpBinary()), probe(mysqlBinary())]);
  const tools = { mysqldump, mysql, mysqldumpPath: mysqldumpBinary(), mysqlPath: mysqlBinary() };
  if (!dir || problem) return { configured: Boolean(dir), directory: dir, problem, totalBytes: 0, files: [], tools };

  // Only what `resolveFile` would serve: a regular file with the snapshot writer's name shape.
  const entries = (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && SNAPSHOT_NAME.test(e.name));
  const slugs = new Set<string>();
  const parsed = entries.map((e) => {
    const slug = SNAPSHOT_NAME.exec(e.name)?.groups?.slug?.toLowerCase() ?? null;
    if (slug) slugs.add(slug);
    return { name: e.name, slug };
  });

  const orgs = slugs.size
    ? await controlPrisma.organization.findMany({ where: { slug: { in: [...slugs] } }, select: { id: true, slug: true, name: true, database: { select: { id: true } } } })
    : [];
  const bySlug = new Map(orgs.map((o) => [o.slug, o]));

  const files: SnapshotFile[] = [];
  let totalBytes = 0;
  for (const p of parsed) {
    const stat = await fsp.stat(path.join(dir, p.name)).catch(() => null);
    if (!stat) continue;
    totalBytes += stat.size;
    const org = p.slug ? bySlug.get(p.slug) : undefined;
    files.push({
      id: p.name,
      slug: p.slug,
      organizationId: org?.id ?? null,
      organizationName: org?.name ?? null,
      // Restorable only into an org that exists and has no database of its own right now.
      restorable: Boolean(org && !org.database),
      bytes: stat.size,
      createdAt: stat.birthtime.toISOString(),
      modifiedAt: stat.mtime.toISOString()
    });
  }
  files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
  return { configured: true, directory: dir, problem: null, totalBytes, files, tools };
}

/** The absolute path of one snapshot, for streaming it to the operator. */
export async function snapshotPath(id: string): Promise<{ full: string; bytes: number }> {
  const { full } = await resolveFile(id);
  const stat = await fsp.stat(full);
  return { full, bytes: stat.size };
}

export async function deleteSnapshot(id: string, actorLabel: string): Promise<{ deleted: true; id: string }> {
  const { full } = await resolveFile(id);
  await fsp.rm(full);
  await platformAudit("PLATFORM_ADMIN", actorLabel, "backup.snapshot_deleted", "Snapshot", id);
  return { deleted: true, id };
}

/** Run `mysql < file` against the provisioning server. Resolves with stderr on a non-zero exit. */
function importDump(databaseName: string, file: string, baseUrl: string): Promise<void> {
  const url = new URL(baseUrl);
  return new Promise((resolve, reject) => {
    const child = spawn(
      mysqlBinary(),
      ["--host", url.hostname, "--port", url.port || "3306", "--user", decodeURIComponent(url.username), "--default-character-set=utf8mb4", databaseName],
      { env: { ...process.env, MYSQL_PWD: decodeURIComponent(url.password) }, stdio: ["pipe", "ignore", "pipe"] }
    );
    let stderr = "";
    const timer = setTimeout(() => child.kill(), 30 * 60 * 1000);
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new AppError(503, (error as NodeJS.ErrnoException).code === "ENOENT" ? `${mysqlBinary()} was not found on the API host (set MYSQL_PATH).` : error.message));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new AppError(502, `mysql exited ${code}: ${stderr.trim().slice(0, 400)}`));
    });
    fs.createReadStream(file).pipe(child.stdin);
  });
}

/**
 * The sign-in providers are kept in the control database, so what a snapshot says about who set them up can be older than they are. From now on nobody is known to have
 * done it, which investigations in Buddy Chat go by (sign-in-people.ts). A snapshot from before that table has nothing that could be wrong.
 */
export async function noteRestoredSignIn(dsn: string): Promise<void> {
  const db = new ControlPrismaClient({ adapter: mysqlAdapter(dsn) });
  try {
    for (const what of ["SSO_GOOGLE", "SSO_MICROSOFT", "SSO_SAML", "SSO_LDAP"] as const) await noteSignIn(db, NOBODY_KNOWN, what);
  } catch (error) {
    // Some servers keep and report table names in lower case.
    if (!/SignInChange/i.test(String((error as Error).message))) throw error;
  } finally {
    await db.$disconnect();
  }
}

/**
 * A phone whose key was removed since the snapshot could sign in again: it may be the lost one. So all of them go, and people add their phones again. A snapshot from before
 * this table has none.
 */
export async function endRestoredDeviceKeys(dsn: string): Promise<void> {
  const db = new PrismaClient({ adapter: mysqlAdapter(dsn) });
  try {
    await db.deviceKey.deleteMany({});
  } catch (error) {
    if ((error as { code?: unknown }).code !== "P2021") throw error;
  } finally {
    await db.$disconnect();
  }
}

/** Later than any copy a snapshot can hold, also one that a clock or a time zone running ahead has dated. */
const ALL_OF_THEM = new Date("9999-01-01T00:00:00Z");

/**
 * The keys and waiting copies of Private chat in a snapshot are of an earlier day and may have been used since (buddy/private/after-restore.ts). They go before the workspace opens, through a
 * client of its own: a cached one could belong to the database that was deleted. It is written down first, so that a message lost with the days since can still be reported. A snapshot from
 * before these tables has nothing to clean up.
 */
async function clearRestoredPrivateChat(org: { id: string; slug: string }, dsn: string): Promise<{ keys: number; copies: number }> {
  const client = new PrismaClient({ adapter: mysqlAdapter(dsn) });
  try {
    const [{ tables }] = await client.$queryRaw<[{ tables: bigint }]>`
      SELECT COUNT(*) AS tables FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name IN ('BuddyPrivateKey', 'BuddyPrivateItem')`;
    if (Number(tables) === 0) return { keys: 0, copies: 0 };
    return await tenantContext.run({ orgId: org.id, orgSlug: org.slug, client }, async () => {
      await noteRestore(new Date());
      return clearAfterRestore(ALL_OF_THEM);
    });
  } finally {
    await client.$disconnect();
  }
}

export interface RestoreResult {
  restored: true;
  organizationId: string;
  slug: string;
  databaseName: string;
  status: string;
  /** Its company-domain claim, released at deletion: re-made if still free ("claimed"), left with the
   *  workspace that took it since ("taken"), or nothing to claim ("none"). */
  domainClaim: "claimed" | "taken" | "none";
  /** What went of Private chat: public keys and waiting copies from the day of the snapshot. */
  privateChat: { keys: number; copies: number };
}

/**
 * Re-create a deleted workspace's database from a snapshot and re-register it.
 *
 * The organisation row survives deletion as ARCHIVED (that is why the slug is never quietly
 * reissued), so a restore is: make the database again, import the dump, write a fresh `OrgDatabase`
 * with an encrypted DSN, and put the workspace back into GRACE — reachable, billing open, nothing
 * else — with the retention clock HELD so the daily pass cannot delete it again while somebody is
 * still deciding. It is deliberately not returned to ACTIVE: what happens next is a commercial
 * conversation, not a database operation.
 *
 * Unless Private chat could not be cleaned up: then the workspace is back but stays ARCHIVED, so nobody gets in, and the error says what to do. Its reason on the
 * Organizations page says the same.
 */
export async function restoreSnapshot(id: string, orgId: string, confirmSlug: string, actorLabel: string): Promise<RestoreResult> {
  if (!env.TENANT_DB_PROVISION_BASE_URL) {
    throw new AppError(409, "Restoring needs TENANT_DB_PROVISION_BASE_URL — the same server new tenant databases are created on.");
  }
  const org = await controlPrisma.organization.findUnique({ where: { id: orgId }, include: { database: { select: { id: true, databaseName: true } } } });
  if (!org) throw new AppError(404, "Organization not found");
  if (org.slug !== confirmSlug.trim().toLowerCase()) throw new AppError(422, "The slug you typed does not match this workspace.");
  // The snapshot must be THIS workspace's (M8). The typed slug above only proves the operator named
  // the target; nothing compared it with whose data the file holds, so workspace A's snapshot could be
  // restored into workspace B. The name is the writer's `<slug>-<timestamp>.sql`, and the regex's
  // timestamp anchor is what stops "acme" matching a file of "acme-corp".
  const snapshotSlug = SNAPSHOT_NAME.exec(id)?.groups?.slug?.toLowerCase() ?? null;
  if (snapshotSlug !== org.slug) {
    throw new AppError(
      422,
      snapshotSlug
        ? `That snapshot is of "${snapshotSlug}", not "${org.slug}". A snapshot can only be restored into the workspace it was taken from.`
        : "That file is not named like a snapshot of any workspace, so it cannot be restored."
    );
  }
  // RULE 2. A live workspace is never restored over.
  if (org.database) {
    throw new AppError(409, `"${org.slug}" already has a database (${org.database.databaseName}). Restoring would overwrite live data, so it is refused — archive or delete it first if that is really what you want.`);
  }

  const { full } = await resolveFile(id);
  const databaseName = `tenant_${org.slug.replace(/-/g, "_")}`;
  if (!SAFE_DB_NAME.test(databaseName)) throw new AppError(500, `Refusing to create a database with an unexpected name: ${databaseName}`);

  const base = new URL(env.TENANT_DB_PROVISION_BASE_URL);
  const bootstrap = new URL(base.toString());
  bootstrap.pathname = "/mysql";
  const scratch = new ControlPrismaClient({ adapter: mysqlAdapter(bootstrap.toString()) });
  try {
    await scratch.$executeRawUnsafe(`CREATE DATABASE IF NOT EXISTS \`${databaseName}\``);
  } finally {
    await scratch.$disconnect();
  }

  await importDump(databaseName, full, base.toString());

  const dsn = new URL(base.toString());
  dsn.pathname = `/${databaseName}`;
  await controlPrisma.orgDatabase.create({
    data: { organizationId: org.id, encryptedDsn: encryptSecret(dsn.toString()), host: base.hostname, databaseName, migratedAt: new Date() }
  });
  await noteRestoredSignIn(dsn.toString());
  let privateChat = { keys: 0, copies: 0 };
  const undone: string[] = [];
  try {
    await endRestoredDeviceKeys(dsn.toString());
  } catch (error) {
    undone.push(
      `Phones that sign in with fingerprint or face could not be removed (${errorCodeOf(error)}), and a lost one may be among them. In the database ${databaseName} run "DELETE FROM DeviceKey".`
    );
  }
  try {
    privateChat = await clearRestoredPrivateChat(org, dsn.toString());
  } catch (error) {
    undone.push(
      `Private chat could not be cleaned up (${errorCodeOf(error)}). ` +
        `On the API host run "npm run buddy:private-after-restore -w apps/api -- --workspace=${org.slug} --apply" until it reports no failure.`
    );
  }
  const stillToDo =
    undone.length === 0 ? null : `The database of "${org.slug}" was restored from ${id}, but the workspace is still closed: ${undone.join(" ")} Then set the workspace to Grace under Organizations.`;
  if (stillToDo) console.error(`[platform-backup] ${stillToDo}`);
  const updated = await controlPrisma.organization.update({
    where: { id: org.id },
    data: {
      status: stillToDo ? "ARCHIVED" : "GRACE",
      graceStartedAt: new Date(),
      retentionDeletedAt: null,
      // Held, so the daily pass cannot delete what an operator has just spent effort restoring.
      retentionHold: true,
      suspendedAt: null,
      suspendedReason: stillToDo ?? `Restored from snapshot ${id}.`
    },
    select: { status: true }
  });

  // The claim went with the deletion. Re-made only if the domain is still free — a company that has
  // signed up again since owns it now, and the restored workspace is the newcomer (the operator sees
  // "taken" in the result and can reassign on Company domains if that is wrong).
  const domainClaim = await reclaimAfterRestore({ id: org.id, ownerEmail: org.ownerEmail });

  await platformAudit("PLATFORM_ADMIN", actorLabel, "backup.snapshot_restored", "Organization", org.id, {
    slug: org.slug,
    snapshot: id,
    databaseName,
    domainClaim,
    privateChat: stillToDo ? "failed" : privateChat
  });
  if (stillToDo) throw new AppError(502, stillToDo, { code: "PRIVATE_CHAT_CLEANUP_FAILED" });
  return { restored: true, organizationId: org.id, slug: org.slug, databaseName, status: updated.status, domainClaim, privateChat };
}
