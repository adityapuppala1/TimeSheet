/**
 * The keys of a person's phones end where their way of signing in changes: in the transaction that sets a password or an address (reset-token.service.ts, voidOutstandingResetTokens, which every
 * such change goes through) or a second step (mfa.service.ts). They go for good when the account is closed (user-access.service.ts).
 *
 * This is the tidy half. The other one is the stamp of each key (sign-in.ts): also after a change that forgot to come here, an old key opens nothing.
 */
import type { Prisma } from "@prisma/client";

/** STALE: it had stopped working, and gave way to a new one. */
export type DeviceKeyEnd = "PERSON" | "ADMIN" | "SIGN_IN" | "STALE";

export async function endDeviceKeys(db: Pick<Prisma.TransactionClient, "deviceKey">, userId: string): Promise<void> {
  await db.deviceKey.updateMany({ where: { userId, removedAt: null }, data: { removedAt: new Date(), removedWhy: "SIGN_IN" satisfies DeviceKeyEnd } });
}
