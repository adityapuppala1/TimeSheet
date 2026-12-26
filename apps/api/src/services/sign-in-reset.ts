/**
 * Programme phase 7 D18: somebody who resets another person's sign-in could sign in as them, so that account's private HR reports
 * shut in the same write, until a committee member confirms with the person (services/hr-private-cases/). Spread it into the data of
 * every write that sets a password, changes the sign-in email or removes two-step sign-in FOR somebody. Not for a person's own
 * change, their own emailed reset, or a new account.
 */
export const signInResetBy = (actorId: string | null, targetId: string, now = new Date()): { signInResetByOtherAt?: Date } => (actorId === targetId ? {} : { signInResetByOtherAt: now });
