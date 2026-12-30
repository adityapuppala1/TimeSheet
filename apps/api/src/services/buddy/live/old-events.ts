/** Events are for connections that are open now. Longer than any of them stays open without a successful read, nobody asks for them. */
import { prisma } from "../../../config/prisma.js";

const KEPT_MINUTES = 10;
export const DELETE_AT_ONCE = 5_000;

/** Of the workspace this runs in. Answers how many went, at most DELETE_AT_ONCE. */
export const deleteOldEvents = (): Promise<number> =>
  prisma.$transaction((tx) => tx.$executeRaw`DELETE FROM \`BuddyEvent\` WHERE createdAt < UTC_TIMESTAMP(3) - INTERVAL ${KEPT_MINUTES} MINUTE ORDER BY createdAt LIMIT ${DELETE_AT_ONCE}`, { isolationLevel: "ReadCommitted" });
