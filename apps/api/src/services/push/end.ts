/**
 * Ends pushes where something ends: a sign-out, a password change, closed access, somebody else at the same browser.
 *
 * This is the tidy half. The other one is who.ts: a device counts only while its session does, which is asked again for every push. So a failure here
 * is logged and stops nobody from signing out.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { pushKeys } from "./keys.js";

async function quietly(work: () => Promise<unknown>): Promise<void> {
  if (!pushKeys()) return;
  try {
    await work();
  } catch (error) {
    console.warn(`[push] devices not ended: ${errorCodeOf(error)}`);
  }
}

export const endPushOfSessions = (sessionIds: readonly string[]): Promise<void> => quietly(() => prisma.pushDevice.deleteMany({ where: { sessionId: { in: [...sessionIds] } } }));

export const endPushOfPerson = (userId: string): Promise<void> => quietly(() => prisma.pushDevice.deleteMany({ where: { userId } }));

/** Somebody signed in to this browser: pushes for whoever used it before end, also when they never signed out. Every sign-in waits for this, so it asks by an
 *  index of its own (PushDevice.browserId) and never searches the sessions. */
export const endPushOfOthersHere = (browserId: string | undefined, userId: string): Promise<void> =>
  quietly(async () => {
    if (browserId) await prisma.pushDevice.deleteMany({ where: { browserId, userId: { not: userId } } });
  });
