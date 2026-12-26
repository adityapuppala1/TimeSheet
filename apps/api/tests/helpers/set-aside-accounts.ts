import type { PrismaClient } from "@prisma/client";

/**
 * Takes every account that is there out of the head count, so that only the invented people of a test count. The answer puts each one
 * back as it was: the other files read the same database, and a service account that comes back as an employee is counted there.
 */
export async function setAsideAccounts(db: PrismaClient): Promise<() => Promise<void>> {
  const before = await db.user.findMany({ select: { id: true, accountType: true } });
  await db.user.updateMany({ data: { accountType: "EXTERNAL" } });
  return async () => {
    for (const accountType of new Set(before.map((u) => u.accountType))) {
      await db.user.updateMany({ where: { id: { in: before.filter((u) => u.accountType === accountType).map((u) => u.id) } }, data: { accountType } });
    }
  };
}
