/**
 * Moves every workspace's Buddy Chat key onto the active master key (BUDDY_DATA_KEYS). Messages are not touched: a master key only
 * wraps one small key per workspace.
 *
 * TO REPLACE A MASTER KEY: add v2 next to v1, deploy to every replica (BUDDY_DATA_KEY_ACTIVE=1 until all have it, then unset), run
 * this with --apply, run it again without. Remove v1 only when that second run exits 0.
 *
 *   npm run buddy:rekey -w apps/api                # dry run: opens every key and counts, writes nothing
 *   npm run buddy:rekey -w apps/api -- --apply
 *
 * Every workspace with a database is visited, archived ones too. One that fails does not stop the others, and nothing is written in
 * it. Exit codes: 0 all on the active key; 1 a workspace failed or the run was refused; 2 a bad argument; 3 keys still to move.
 * Prints counts and codes only.
 */
import { controlPrisma } from "../src/config/control-prisma.js";
import { disconnectAllTenantClients, getTenantClient } from "../src/config/prisma.js";
import { tenantContext } from "../src/config/tenant-context.js";
import { rekeyWorkspaceKeys, type BuddyRekeyReport } from "../src/services/buddy/workspace-key.js";
import { getBuddyKeyRing, type BuddyKeyRing } from "../src/utils/buddy-crypto.js";
import { decryptSecret } from "../src/utils/encryption.js";
import { errorCodeOf } from "../src/utils/error-code.js";

/** The ring, or null after saying why not. A ring pinned below its newest key would leave the keys where they are. */
function readyRing(): BuddyKeyRing | null {
  try {
    const ring = getBuddyKeyRing();
    if (ring.active === Math.max(...ring.versions())) return ring;
    console.error("buddy:rekey refused: BUDDY_DATA_KEY_ACTIVE pins an older key. Unset it first.");
  } catch (error) {
    console.error(`buddy:rekey refused (${errorCodeOf(error)}): BUDDY_DATA_KEYS is not set.`);
  }
  return null;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--apply")) {
    console.error("Usage: npm run buddy:rekey -w apps/api [-- --apply]");
    return 2;
  }
  const apply = args.includes("--apply");
  const ring = readyRing();
  if (!ring) return 1;

  const orgs = await controlPrisma.organization.findMany({ include: { database: true }, orderBy: { slug: "asc" } });
  console.log(`buddy:rekey ${apply ? "APPLY" : "DRY RUN (add -- --apply to write)"}; active key v${ring.active}; ${orgs.length} workspace(s).`);
  let [failed, pending] = [0, 0];
  for (const org of orgs) {
    if (!org.database) continue;
    try {
      const client = await getTenantClient(org.id, decryptSecret(org.database.encryptedDsn));
      const report: BuddyRekeyReport = await tenantContext.run({ orgId: org.id, orgSlug: org.slug, client }, () => rekeyWorkspaceKeys(org.id, { apply }, ring));
      pending += report.pending;
      const counts = Object.entries(report.before).map(([version, count]) => `v${version}: ${count}`);
      console.log(`${org.slug} ${counts.length > 0 ? `${counts.join(", ")}; moved ${report.moved}, still to move ${report.pending}` : "never used Buddy Chat"}`);
    } catch (error) {
      failed += 1;
      // The code only: a driver message can carry a host or a query.
      console.error(`${org.slug} FAILED (${errorCodeOf(error)})`);
    }
  }
  if (failed > 0) console.error(`${failed} workspace(s) failed. Do not remove an old key yet.`);
  else if (pending > 0) console.log(`${pending} key(s) are not on the active key; run it${apply ? " again" : ""} with -- --apply.`);
  else console.log("Every key is on the active master key.");
  if (failed > 0) return 1;
  return pending > 0 ? 3 : 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error(`buddy:rekey FAILED (${errorCodeOf(error)})`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectAllTenantClients();
    await controlPrisma.$disconnect();
  });
