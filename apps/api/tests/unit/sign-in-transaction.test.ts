/** What somebody is told when a sign-in, or a change of their own way to sign in, can't be written: whether it is their account that is busy, or everybody at once. */
import type { PrismaClient } from "@prisma/client";
import { expect, it } from "vitest";
import { AppError } from "../../src/middleware/error.js";
import { signInTransaction } from "../../src/services/sign-in-people.js";
import { runInTenant } from "../helpers/tenant-context.js";

const BUSY = "This account is busy.";
const P2028 = Object.assign(new Error("Transaction API error"), { code: "P2028" });
const poolTimeout = Object.assign(new Error("raw"), { cause: { originalCode: "45028" } });
const deadlock = Object.assign(new Error("raw"), { code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "1213" } } } });
const refused = new AppError(401, "No.");
const CROWDED = { statusCode: 503, code: "SIGN_IN_CROWDED", message: "Many people are signing in. Try again in a moment." };

const asked: unknown[] = [];
const run = (how: { before?: unknown; within?: unknown }) => {
  const client = {
    $transaction: async (work: (tx: unknown) => Promise<unknown>, options: unknown) => {
      asked.push(options);
      if (how.before) throw how.before;
      return work({});
    }
  } as unknown as PrismaClient;
  return runInTenant(client, () => signInTransaction(BUSY, async () => (how.within ? Promise.reject(how.within) : "done")), "org-1");
};

it("waits longer for a connection than Prisma does by itself", async () => {
  await expect(run({})).resolves.toBe("done");
  expect(asked.at(-1)).toEqual({ isolationLevel: "ReadCommitted", maxWait: 15_000, timeout: 20_000 });
});
it.each<[string, Parameters<typeof run>[0], object]>([
  ["no transaction could begin in time", { before: P2028 }, CROWDED],
  ["the pool had no connection in time", { before: poolTimeout }, CROWDED],
  ["it began and ran out of time, waiting for the same account", { within: P2028 }, { statusCode: 409, code: "USER_BUSY", message: BUSY }],
  ["a deadlock", { within: deadlock }, { statusCode: 409, code: "USER_BUSY", message: BUSY }]
])("%s", async (_what, how, answer) => {
  await expect(run(how)).rejects.toMatchObject(answer);
});
it("what the work itself refuses, and any other fault, stays as it is", async () => {
  await expect(run({ within: refused })).rejects.toBe(refused);
  const fault = new Error("something else");
  await expect(run({ before: fault })).rejects.toBe(fault);
});
