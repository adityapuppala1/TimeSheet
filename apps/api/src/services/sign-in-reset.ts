/**
 * Somebody else changed how an account can be signed in to, so they could act as that person. Spread this into the data of a write that sets a password, changes
 * the sign-in email or removes two-step sign-in FOR somebody. Not for a person's own change, their own emailed reset, or a new account.
 *
 *   signInResetByOtherAt     private HR reports (programme phase 7 D18) shut in the same write, until a committee member confirms with the person, which clears
 *                            it (services/hr-private-cases/)
 *
 * THE SAME TRANSACTION ENDS THE PERSON'S PRIVATE CHAT DEVICES, as its last step: buddy/private/end.ts, endPrivateAfterReset. tests/unit/sign-in-writes.test.ts finds a place that forgets it.
 *
 * Investigations have a record of their own of every such change, also of a person's own, written beside this and never cleared (sign-in-people.ts).
 */
export const signInResetBy = (actorId: string | null, targetId: string, now = new Date()): { signInResetByOtherAt?: Date } => (isResetByOther(actorId, targetId) ? { signInResetByOtherAt: now } : {});
/** null: nobody of this workspace, the platform's console. */
export const isResetByOther = (actorId: string | null, targetId: string): boolean => actorId !== targetId;
