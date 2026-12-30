/**
 * How much space Buddy Chat uses: its files, exactly, and its part of the database: AN ESTIMATE, from the sizes the database itself keeps for its tables, so it costs one small
 * question however many messages there are. It can be off by some percent, and space that was freed is counted until the database gives it
 * back. The key of the workspace and its settings are in it too; they are too small to matter.
 */
import { prisma } from "../../../config/prisma.js";
import { heldByFiles } from "../files/space.js";

export async function estimateStorage(): Promise<number> {
  return prisma.$transaction(async (tx) => {
    // MySQL answers from a copy that can be a day old, unless this connection asks for the current sizes. MariaDB has no such copy, and no such setting.
    const [{ version }] = await tx.$queryRaw<{ version: string }[]>`SELECT VERSION() AS version`;
    const cached = !/mariadb/i.test(version);
    if (cached) await tx.$executeRaw`SET SESSION information_schema_stats_expiry = 0`;
    try {
      const [{ bytes }] = await tx.$queryRaw<{ bytes: unknown }[]>`
        SELECT CAST(COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) AS CHAR) AS bytes FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'Buddy%'`;
      return Math.round(Number(bytes)) + (await heldByFiles(tx));
    } finally {
      // The connection goes back to the pool as it was.
      if (cached) await tx.$executeRaw`SET SESSION information_schema_stats_expiry = DEFAULT`;
    }
  });
}
