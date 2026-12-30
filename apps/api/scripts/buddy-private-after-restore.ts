/**
 * After a database was restored from a backup: deletes the one-time keys, the fallback keys and the waiting copies of Private chat. They are of an earlier day, and may have been used since
 * (services/buddy/private/after-restore.ts). Devices bring new keys the next time they are open. MESSAGES THAT WAITED ARE LOST for the devices that had not fetched them.
 * It also writes down that a backup was put back, so that people can report messages whose entry was lost with it. Run it for that, too, when there is nothing to delete.
 *
 * Only right after a restore, with the API stopped:
 *
 *   npm run buddy:private-after-restore -w apps/api                             # dry run: counts, writes nothing
 *   npm run buddy:private-after-restore -w apps/api -- --apply                  # every workspace
 *   npm run buddy:private-after-restore -w apps/api -- --workspace=acme --apply # one
 *
 * --until=<time, as 2027-03-01T09:00Z>: copies made after it stay. For a second run once people are writing again: give the time the restore was done.
 *
 * Every workspace with a database is visited, archived ones too. One that fails does not stop the others. What will go is printed before anything does, and it can be stopped and run again.
 * Exit codes: 0 nothing is left; 1 a workspace failed; 2 a bad argument or an unknown workspace; 3 a dry run found something. Prints counts, times and codes only.
 */
import { controlPrisma } from "../src/config/control-prisma.js";
import { disconnectAllTenantClients, getTenantClient } from "../src/config/prisma.js";
import { tenantContext } from "../src/config/tenant-context.js";
import { clearAfterRestore, countAfterRestore, noteRestore, nothingLeft, parseAfterRestoreArgs, type AfterRestoreArgs, type AfterRestoreCount } from "../src/services/buddy/private/after-restore.js";
import { decryptSecret } from "../src/utils/encryption.js";
import { errorCodeOf } from "../src/utils/error-code.js";

const USAGE = "Usage: npm run buddy:private-after-restore -w apps/api [-- [--workspace=<slug>] [--until=<time, as 2027-03-01T09:00Z>] [--apply]]";

const inWords = (count: AfterRestoreCount) => `${count.oneTimeKeys} one-time keys, ${count.fallbackKeys} fallback keys, ${count.copies} waiting copies${count.newestCopy ? ` (the newest of ${count.newestCopy.toISOString()})` : ""}`;

/** One workspace. true: something is left to delete. */
async function visit(slug: string, { apply, until }: AfterRestoreArgs): Promise<boolean> {
  const count = await countAfterRestore(until);
  if (apply) await noteRestore(until);
  if (nothingLeft(count)) {
    console.log(`${slug} nothing to delete`);
    return false;
  }
  console.log(`${slug} ${apply ? "deleting" : "would delete"} ${inWords(count)}`);
  if (!apply) return true;
  const gone = await clearAfterRestore(until);
  console.log(`${slug} deleted ${gone.keys} keys and ${gone.copies} copies`);
  return false;
}

async function main(): Promise<number> {
  const args = parseAfterRestoreArgs(process.argv.slice(2));
  if (!args) {
    console.error(USAGE);
    return 2;
  }
  const orgs = await controlPrisma.organization.findMany({ where: args.workspace === null ? {} : { slug: args.workspace }, include: { database: true }, orderBy: { slug: "asc" } });
  if (args.workspace !== null && orgs.length === 0) {
    console.error(`There is no workspace ${args.workspace}.\n${USAGE}`);
    return 2;
  }
  console.log(`buddy:private-after-restore ${args.apply ? "APPLY" : "DRY RUN (add -- --apply to delete)"}; copies up to ${args.until.toISOString()}; ${orgs.length} workspace(s).`);
  let [failed, left] = [0, 0];
  for (const org of orgs) {
    if (!org.database) continue;
    try {
      const client = await getTenantClient(org.id, decryptSecret(org.database.encryptedDsn));
      if (await tenantContext.run({ orgId: org.id, orgSlug: org.slug, client }, () => visit(org.slug, args))) left += 1;
    } catch (error) {
      failed += 1;
      // The code only: a driver message can carry a host or a query.
      console.error(`${org.slug} FAILED (${errorCodeOf(error)}). Run it again.`);
    }
  }
  if (failed > 0) return 1;
  if (left > 0) console.log("Dry run only; nothing was deleted. Run it with -- --apply.");
  return left > 0 ? 3 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`buddy:private-after-restore FAILED (${errorCodeOf(error)})`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectAllTenantClients();
    await controlPrisma.$disconnect();
  });
