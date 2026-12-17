/**
 * Moves every encrypted HR value in every workspace onto the HR key ring's active version
 * (spec 2026-12-14-hrms-design.md section 6 C9; plan 1b Task 8, decision D3), and recomputes every
 * HR blind index under it (plan 2 D13: EmployeeProfile.bankAccountIdx and a pending bank request's
 * HrChangeRequest.matchIdx; until they move, lookups match across every ring version, so do not
 * remove the old key first). The rules live in src/services/hr-rekey.service.ts; this file only
 * loops over the workspaces and prints one line per column, blind indexes marked "(blind index)".
 *
 * ROTATION RUNBOOK (as the env templates put it):
 *   # Format: v1:<64 hex>[,v2:<64 hex>]. Newest version encrypts; older ones only decrypt.
 *   # Rotate: add v2, deploy, run `npm run hr:rekey -w apps/api -- --apply`, then remove v1.
 *   # HR_DATA_KEY_ACTIVE pins the encrypting version during a rolling deploy.
 * In full (D3): add the key, roll it out (pinned with HR_DATA_KEY_ACTIVE=<old> on a rolling deploy),
 * unpin, run the dry run, run `--apply`, and remove the old key only once a dry run shows zero rows
 * on it in every workspace and the run exits 0.
 *
 * Run with the app's own environment (e.g. docker compose exec api ...): the same HR_DATA_KEYS the
 * app uses. A ring with the right version numbers but other keys is caught by the key check
 * (HR_REKEY_KEY_MISMATCH, below) before anything is written.
 *
 * Replicas: an app replica still pinned to (or still running a ring whose newest key is) an older
 * version keeps WRITING rows on that version while this runs. Re-run the dry run after every replica
 * runs the new ring; only a dry run exiting 0 means the old key can go.
 *
 *   npm run hr:rekey -w apps/api                       # dry run: counts per version, writes nothing
 *   npm run hr:rekey -w apps/api -- --apply            # re-encrypt the rows not on the active version
 *   npm run hr:rekey -w apps/api -- --apply --verify   # ... then decrypt every row to prove it
 *   docker compose exec api npm run hr:rekey -w apps/api -- --apply
 *
 * Options: --apply, --verify, --batch-size=<n> (rows per page, default 200).
 *
 * REFUSES (exit 1, nothing read or written): no HR_DATA_KEYS (HR_KEYS_MISSING), or
 * HR_DATA_KEY_ACTIVE pinning a version below the ring's newest key (HR_REKEY_PINNED). A workspace is
 * refused on its own, nothing written in it, and the others still run, when it holds rows on a
 * version the ring lacks (HR_KEY_VERSION_UNKNOWN, with the counts) or, with --apply, when sampled
 * rows do not decrypt with this ring's keys (HR_REKEY_KEY_MISMATCH: the wrong environment).
 *
 * Every workspace that has a database is visited, suspended AND archived ones included (archiving can
 * be reversed, and their data must move too before the old key goes); a workspace with no database
 * is skipped. One workspace failing does not stop the rest.
 *
 * EXIT CODES:
 *   0  every row in every workspace is on the active version, and nothing failed;
 *   1  a workspace failed or was refused, or a row failed to move or verify;
 *   2  a bad argument;
 *   3  rows are still not on the active version: on a dry run, rows to move; after --apply, rows
 *      "raced" (changed by the app mid-run, left alone). Run it (again) with --apply.
 *
 * Prints counts, row ids and error codes only: never a value, a ciphertext or a key.
 */
import { controlPrisma } from "../src/config/control-prisma.js";
import { disconnectAllTenantClients, getTenantClient } from "../src/config/prisma.js";
import { tenantContext } from "../src/config/tenant-context.js";
import {
  HR_REKEY_ORG_WHERE,
  assertHrRingReadyForRekey,
  formatHrRekeyReport,
  hrRekeyExitCode,
  hrRekeyPendingRows,
  hrRekeyReportFailed,
  parseHrRekeyArgs,
  rekeyHrData,
  type HrRekeyArgs,
  type HrRekeyReport
} from "../src/services/hr-rekey.service.js";
import { decryptSecret } from "../src/utils/encryption.js";
import { errorCodeOf } from "../src/utils/error-code.js";
import { getHrKeyRing, type HrKeyRing } from "../src/utils/hr-crypto.js";

const USAGE = "Usage: npm run hr:rekey -w apps/api [-- --apply] [--verify] [--batch-size=<n>]";

type Org = Awaited<ReturnType<typeof listOrgs>>[number];

function listOrgs() {
  return controlPrisma.organization.findMany({
    where: HR_REKEY_ORG_WHERE,
    include: { database: true },
    orderBy: { slug: "asc" }
  });
}

/** The ring, or null after printing why the run is refused. Touches no database. */
function readyRing(): HrKeyRing | null {
  try {
    const ring = getHrKeyRing();
    assertHrRingReadyForRekey(ring);
    return ring;
  } catch (error) {
    // Both messages name versions, never keys.
    console.error(`hr:rekey refused (${errorCodeOf(error)}): ${(error as Error).message}`);
    return null;
  }
}

/** Re-keys one workspace and prints its lines. Resolves to its report, "skipped" without a
 *  database, or null when it threw. */
async function rekeyOrg(org: Org, args: HrRekeyArgs): Promise<HrRekeyReport | "skipped" | null> {
  if (!org.database) {
    console.log(`${org.slug} (no database registered; skipped)`);
    return "skipped";
  }
  try {
    const client = await getTenantClient(org.id, decryptSecret(org.database.encryptedDsn));
    const report = await tenantContext.run({ orgId: org.id, orgSlug: org.slug, client }, () =>
      rekeyHrData({ apply: args.apply, verify: args.verify, batchSize: args.batchSize })
    );
    for (const line of formatHrRekeyReport(report)) console.log(line);
    return report;
  } catch (error) {
    // The code only: a driver message can carry a host or a query.
    console.error(`${org.slug} FAILED (${errorCodeOf(error)})`);
    return null;
  }
}

async function main(): Promise<number> {
  let args: HrRekeyArgs;
  try {
    args = parseHrRekeyArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  const ring = readyRing();
  if (!ring) return 1;

  const orgs = await listOrgs();
  console.log(`hr:rekey ${args.apply ? "APPLY" : "DRY RUN (add -- --apply to write)"}${args.verify ? " + verify" : ""}; active key v${ring.active}; ${orgs.length} workspace(s).`);

  const failedOrgs: string[] = [];
  const reports: HrRekeyReport[] = [];
  // One workspace at a time, on purpose: a re-key is a maintenance pass, not a race.
  for (const org of orgs) {
    const result = await rekeyOrg(org, args);
    if (result === "skipped") continue;
    if (result === null) failedOrgs.push(org.slug);
    else {
      reports.push(result);
      if (hrRekeyReportFailed(result)) failedOrgs.push(org.slug);
    }
  }

  return printSummary(args, reports, failedOrgs);
}

/** Prints the summary and resolves the exit code (see EXIT CODES in the header). */
function printSummary(args: HrRekeyArgs, reports: HrRekeyReport[], failedOrgs: string[]): number {
  const pending = reports.reduce((sum, report) => sum + hrRekeyPendingRows(report), 0);
  const code = hrRekeyExitCode(reports, failedOrgs.length);
  console.log("--- Summary ---");
  if (failedOrgs.length > 0) {
    console.error(`${failedOrgs.length} workspace(s) need attention: ${failedOrgs.join(", ")}. Do not remove an old key yet.`);
  }
  if (pending > 0) {
    console.log(
      args.apply
        ? `${pending} row(s) changed while this ran and were left alone; run it again (exit 3).`
        : `${pending} row(s) are not on the active version; run it with -- --apply (exit 3).`
    );
  }
  if (code === 0) {
    console.log(
      args.apply
        ? "Done. Re-run the dry run once every app replica runs this ring; remove the old key only when it exits 0."
        : "Every row is on the active version. If every app replica already runs this ring, the old key can be removed."
    );
  }
  else if (code === 3 && !args.apply) console.log("Dry run only; nothing was written.");
  return code;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`hr:rekey FAILED (${errorCodeOf(error)})`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectAllTenantClients();
    await controlPrisma.$disconnect();
  });
