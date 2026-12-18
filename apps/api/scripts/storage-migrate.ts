/**
 * Copies every workspace's existing uploaded files from this host's disk into the remote store
 * (storage phase C, docs/superpowers/specs/2026-12-18-storage-phase-c-design.md). The rules live in
 * src/services/file-store/storage-migration.service.ts; this file only loops over the workspaces.
 *
 * Run it with the app's own environment (the same STORAGE_DRIVER and bucket settings the API uses),
 * after the API is already running on the remote driver: new files then go to the store, old ones
 * keep reading from disk until this has copied them, and nothing 404s at any point.
 *
 *   npm run storage:migrate -w apps/api                   # dry run: counts per workspace, writes nothing
 *   npm run storage:migrate -w apps/api -- --apply        # copy, read back, compare size and sha256
 *   docker compose exec api npm run storage:migrate -w apps/api -- --apply
 *
 * Re-runnable: a file already stored with the same size and sha256 is skipped, so a run that stopped
 * half way continues. A stored object that differs is a conflict and is never overwritten.
 * NEVER deletes a local file. Face imagery and the upload staging area are never copied.
 *
 * EXIT CODES: 0 every file is in the store; 1 a workspace, a file or a conflict needs attention (or the
 * driver is local); 2 a bad argument; 3 a dry run found files to copy (run it with -- --apply).
 *
 * Prints counts, archive paths and error codes only: never a bucket, a credential or file contents.
 */
import { controlPrisma } from "../src/config/control-prisma.js";
import { disconnectAllTenantClients, getTenantClient } from "../src/config/prisma.js";
import { defaultStorageTrees, readWorkspaceFileRefs } from "../src/services/backup-files.service.js";
import { activeStorageDriver, remoteFileStore } from "../src/services/file-store/file-store.js";
import {
  formatStorageMigrationReport,
  migrateWorkspaceFiles,
  parseStorageMigrateArgs,
  storageMigrateExitCode,
  type StorageMigrateArgs,
  type StorageMigrationReport
} from "../src/services/file-store/storage-migration.service.js";
import { decryptSecret } from "../src/utils/encryption.js";
import { errorCodeOf } from "../src/utils/error-code.js";

const USAGE = "Usage: npm run storage:migrate -w apps/api [-- --apply]";

async function main(): Promise<number> {
  let args: StorageMigrateArgs;
  try {
    args = parseStorageMigrateArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const remote = remoteFileStore();
  if (!remote) {
    console.error("storage:migrate refused: STORAGE_DRIVER is local. Set STORAGE_DRIVER=s3 or azure and its settings (docs/DEPLOYMENT.md) first.");
    return 1;
  }

  // Every workspace with a database, archived ones included: their files are still read on restore.
  const orgs = await controlPrisma.organization.findMany({ include: { database: true }, orderBy: { slug: "asc" } });
  console.log(`storage:migrate ${args.apply ? "APPLY" : "DRY RUN (add -- --apply to copy)"} to ${activeStorageDriver()}; ${orgs.length} workspace(s).`);

  const reports: StorageMigrationReport[] = [];
  const failedOrgs: string[] = [];
  for (const org of orgs) {
    const result = await migrateOrg(org, remote, args.apply);
    if (result === "failed") failedOrgs.push(org.slug);
    else if (result !== "skipped") reports.push(result);
  }
  return printSummary(reports, failedOrgs);
}

type Org = { id: string; slug: string; database: { encryptedDsn: string } | null };

/** One workspace: its report, "skipped" without a database, or "failed" (logged by code only). */
async function migrateOrg(org: Org, remote: NonNullable<ReturnType<typeof remoteFileStore>>, apply: boolean): Promise<StorageMigrationReport | "skipped" | "failed"> {
  if (!org.database) {
    console.log(`${org.slug} (no database registered; skipped)`);
    return "skipped";
  }
  try {
    const client = await getTenantClient(org.id, decryptSecret(org.database.encryptedDsn));
    const refs = await readWorkspaceFileRefs(client);
    const report = await migrateWorkspaceFiles({ orgId: org.id, refs, trees: defaultStorageTrees(), remote, apply });
    for (const line of formatStorageMigrationReport(org.slug, report, apply)) console.log(line);
    return report;
  } catch (error) {
    // The code only: a driver message can carry a host, a bucket or a query.
    console.error(`${org.slug} FAILED (${errorCodeOf(error)})`);
    return "failed";
  }
}

function printSummary(reports: StorageMigrationReport[], failedOrgs: string[]): number {
  const code = storageMigrateExitCode(reports, failedOrgs.length);
  console.log("--- Summary ---");
  if (code === 0) console.log("Every file is in the store. Local copies were left in place; remove them only after a backup, if at all.");
  if (code === 1) {
    const which = failedOrgs.length > 0 ? `: ${failedOrgs.join(", ")}` : "";
    console.error(`Needs attention${which}. Re-run after fixing; nothing was overwritten or deleted.`);
  }
  if (code === 3) console.log("Dry run only; nothing was written. Run it with -- --apply.");
  return code;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`storage:migrate FAILED (${errorCodeOf(error)})`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectAllTenantClients();
    await controlPrisma.$disconnect();
  });
