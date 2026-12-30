/**
 * THE RECORD of how somebody could sign in, and where their account and its rights come from. Added to by `noteSignIn` alone, always in the transaction of the change itself, and never
 * changed or cleared. What it is for: sign-in-people.ts. Who asks it whether people are separate: separate-people.ts.
 *
 * EVERY WRITE to a password, an address, a role, an account type, a status or a sign-in setting is listed in tests/unit/sign-in-writes.test.ts, with its row here or the reason why it
 * needs none. A new one fails there.
 *
 * Nothing but types is imported, so that the seed can use it.
 */
import type { Prisma } from "@prisma/client";
import { isHrRole } from "@timesheet/shared";

export type WorkspaceChange = "SSO_GOOGLE" | "SSO_MICROSOFT" | "SSO_SAML" | "SSO_LDAP" | "AUTH_METHOD" | "MAIL_SERVER" | "MAIL_TEXT";
/**
 * PASSWORD: somebody typed it or was shown it, also the first one of a new account. RESET_LINK: they set it themselves with an emailed link. ACTIVE: the account was made active again.
 * ROLE: it got a role with power over other accounts (`gainsPower`). TYPE: its account type was changed.
 */
export type PersonChange = "PASSWORD" | "RESET_LINK" | "EMAIL" | "ACTIVE" | "CREATED" | "ROLE" | "TYPE";

/** Whoever does something, and who else could be the one signed in as them. id null: nobody of this workspace. */
export interface By {
  id: string | null;
  behind: readonly string[];
}
/** Stands for somebody nobody knows: from before the table, the platform, the directory. */
export const UNKNOWN = "?";
export const NOBODY_KNOWN: By = { id: null, behind: [] };

/** The columns hold 65,535 bytes. */
const MOST_BYTES = 60_000;
/** A list that is too long for the column counts as somebody unknown, so as separate from nobody: no reset of a password may fail because of it. */
export function storedPeople(behind: readonly string[]): string {
  const stored = JSON.stringify([...new Set(behind)].sort((a, b) => (a < b ? -1 : 1)));
  return Buffer.byteLength(stored) > MOST_BYTES ? JSON.stringify([UNKNOWN]) : stored;
}

/**
 * By the clock of the database. In the transaction of the change, after its row is locked: the order of the rows is the order of the changes.
 * The id is taken from the account itself: the column ignores case, so an address with the id in capital letters finds the same person, and a row under that spelling would be missed.
 */
export async function noteSignIn(db: Pick<Prisma.TransactionClient, "$executeRaw">, by: By, what: WorkspaceChange | PersonChange, { ofId = null, fresh = false }: { ofId?: string | null; fresh?: boolean } = {}): Promise<void> {
  await db.$executeRaw`INSERT INTO \`SignInChange\` (what, byId, behind, ofId, fresh, \`at\`) VALUES (${what}, ${by.id}, ${storedPeople(by.behind)}, COALESCE((SELECT u.id FROM \`User\` u WHERE u.id = ${ofId}), ${ofId}), ${fresh}, UTC_TIMESTAMP(3))`;
}

/** Roles whose holder can make accounts, or change how others sign in. The others give nobody a way to act as somebody else. */
const hasPower = (role: string): boolean => role === "SUPER_ADMIN" || role === "ADMIN" || role === "RECRUITER" || isHrRole(role);
export const gainsPower = (before: readonly string[], after: readonly string[] | null | undefined): boolean => (after ?? []).some((role) => hasPower(role) && !before.includes(role));
