/**
 * Columns of a User row that must never leave the server: the bcrypt hash, and the two-factor
 * secrets (encrypted at rest, but a stolen copy plus the key is a working second factor) with the
 * replay counter that guards them. A route that returns a whole Prisma user row goes through this.
 */
const SECRET_KEYS = ["passwordHash", "mfaSecret", "mfaPendingSecret", "mfaLastStep"] as const;
type SecretKey = (typeof SECRET_KEYS)[number];

export function withoutUserSecrets<T extends object>(user: T): Omit<T, SecretKey> {
  const copy = { ...user } as Record<string, unknown>;
  for (const key of SECRET_KEYS) delete copy[key];
  return copy as Omit<T, SecretKey>;
}
