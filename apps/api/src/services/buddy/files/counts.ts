/** How many files were sent and refused today, for the dashboard. Counted when it happens, because a file that was refused or deleted leaves no row to count. */
import type { BuddyMeasure } from "../dashboard/daily.js";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { platformDayKey } from "../../../utils/platform-time.js";

/** Never fails what it counts. */
export async function countFiles(measure: Extract<BuddyMeasure, "filesSent" | "filesRefused">, files: number): Promise<void> {
  if (files === 0) return;
  const now = new Date();
  try {
    await prisma.$executeRaw`INSERT INTO \`BuddyDailyTotal\` (\`day\`, \`measure\`, \`value\`, \`updatedAt\`) VALUES (${platformDayKey(now)}, ${measure}, ${files}, ${now}) ON DUPLICATE KEY UPDATE \`value\` = \`value\` + VALUES(\`value\`), \`updatedAt\` = VALUES(\`updatedAt\`)`;
  } catch (error) {
    console.error(`[buddy-files] counting failed: ${errorCodeOf(error)}`);
  }
}
