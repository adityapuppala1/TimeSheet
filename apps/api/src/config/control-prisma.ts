/**
 * The control plane's own Prisma client — a completely separate database from every tenant's
 * own database (see apps/api/prisma/control/schema.prisma). Nothing in the request path reads
 * from this yet (that starts in Phase B1's tenant-resolution middleware); today it's used by
 * provisioning/seed scripts and will grow into the platform-admin console's own data access
 * layer. Never import the tenant `prisma` export (config/prisma.ts) alongside this one inside
 * the same query — they're different databases entirely, and mixing results from both into
 * one response is exactly the kind of mistake the database-per-tenant model exists to make
 * structurally hard: there is no join between them, only two independent clients.
 */
import { PrismaClient } from "../generated/control-client/index.js";
import { mysqlAdapter } from "../utils/prisma-adapter.js";
import { notifyControlWrite } from "./control-change-hook.js";
import { env } from "./env.js";

const READS = new Set(["findUnique", "findUniqueOrThrow", "findFirst", "findFirstOrThrow", "findMany", "count", "aggregate", "groupBy"]);

/** Every write to what a request is let in by: the workspace, its database, its domains and its plan. One hook here instead of a call at each
 *  of the places that write. Raw statements that change them would pass unseen: there are none (tests/unit/control-change-hook.test.ts). */
const tellOfWrites = {
  async $allOperations({ operation, args, query }: { operation: string; args: unknown; query: (args: unknown) => Promise<unknown> }) {
    if (READS.has(operation)) return query(args);
    notifyControlWrite();
    try {
      return await query(args);
    } finally {
      notifyControlWrite();
    }
  }
};

const plain = new PrismaClient({
  adapter: mysqlAdapter(env.CONTROL_DATABASE_URL),
  log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"]
});
// The cast, as in config/prisma.ts: $extends returns a wider type, and everybody else goes on using the plain one.
export const controlPrisma = plain.$extends({
  query: { organization: tellOfWrites, orgDatabase: tellOfWrites, orgDomain: tellOfWrites, planTierLimit: tellOfWrites }
} as unknown as Parameters<PrismaClient["$extends"]>[0]) as unknown as PrismaClient;
