/** For unit tests with a made-up database: nobody else could be the one signed in, and nothing is written down. The real record: buddy-investigation-review.integration. */
import { vi } from "vitest";
import { gainsPower } from "../../src/services/sign-in-record.js";

export const noSignInRecord = {
  ACTOR_TX: {},
  /** The rows the real one locks for writing, one statement each, by a client that has raw statements. The actor's own state: sign-in-overlap.integration. */
  lockActor: vi.fn(async (db: { $queryRaw?: (sql: TemplateStringsArray, ...values: unknown[]) => Promise<unknown> }, { id }: { id: string }, changed: readonly string[] = []) => {
    for (const one of [...new Set(changed)].sort((a, b) => (a < b ? -1 : 1))) if (db.$queryRaw) await db.$queryRaw`SELECT id FROM User WHERE id = ${one} FOR UPDATE`;
    return async () => ({ id, behind: [] });
  }),
  orBusy: () => (error: unknown): never => {
    throw error;
  },
  byResetLink: async (_db: unknown, id: string) => ({ id, behind: [] }),
  gainsPower,
  noteSignIn: vi.fn(async () => undefined)
};
