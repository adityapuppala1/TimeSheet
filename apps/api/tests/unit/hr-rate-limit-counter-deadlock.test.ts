/**
 * HRMS gap fix A3, review fix: the database counter's increment (INSERT ... ON DUPLICATE KEY UPDATE on an expired key, then a
 * locking read) and the lazy sweep can meet on the same expired row. InnoDB then picks a victim (MySQL 1213, Prisma P2034)
 * and rolls it back with nothing written, so the increment is retried ONCE; any other error, or a second deadlock, is thrown
 * (the limiter decides fail open or closed). The sweep reads the expired keys first (a plain read) and deletes them by primary
 * key, so it takes the row locks in the increment's order (primary key, then the resetAt index).
 * The SQL itself is pinned on real MySQL by tests/integration/hr-rate-limit-counter.integration.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  transaction: vi.fn(),
  queryRaw: vi.fn(),
  executeRaw: vi.fn()
}));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: {
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => db.transaction(fn),
    $queryRaw: (...args: unknown[]) => db.queryRaw(...args),
    $executeRaw: (...args: unknown[]) => db.executeRaw(...args)
  }
}));

const { hrDbCounterBackend } = await import("../../src/services/hr-rate-limit-counter.js");

const NOW = new Date("2026-12-16T09:00:00.000Z");
const RESET = new Date(NOW.getTime() + 60_000);
/** A transaction that commits: the upsert, then the locking read returning `hits`. */
const commits = (hits: number) => async (fn: (tx: unknown) => Promise<unknown>) =>
  fn({ $executeRaw: async () => 1, $queryRaw: async () => [{ hits, resetAt: RESET }] });
const fails = (error: unknown) => async () => {
  throw error;
};

const DEADLOCKS: Array<[string, unknown]> = [
  ["Prisma P2034", Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" })],
  ["a raw query's P2010 carrying MySQL 1213", Object.assign(new Error("Raw query failed"), { code: "P2010", meta: { code: "1213" } })],
  ["a driver adapter error with errno 1213", Object.assign(new Error("x"), { code: "P2010", meta: { driverAdapterError: { cause: { errno: 1213 } } } })],
  ["the driver's own error", Object.assign(new Error("ER_LOCK_DEADLOCK"), { errno: 1213, code: "ER_LOCK_DEADLOCK" })]
];

beforeEach(() => {
  db.transaction.mockReset();
  db.queryRaw.mockReset();
  db.executeRaw.mockReset();
});

describe("increment retries a deadlock once", () => {
  it.each(DEADLOCKS)("%s: retried once, and the retry's count is returned", async (_label, error) => {
    db.transaction.mockImplementationOnce(fails(error)).mockImplementationOnce(commits(3));
    await expect(hrDbCounterBackend.increment("hr-test:org:u1", 60_000, NOW)).resolves.toEqual({ hits: 3, resetAt: RESET });
    expect(db.transaction).toHaveBeenCalledTimes(2);
  });

  it("a second deadlock is thrown (once only, never a loop)", async () => {
    const error = DEADLOCKS[0][1];
    db.transaction.mockImplementation(fails(error));
    await expect(hrDbCounterBackend.increment("hr-test:org:u2", 60_000, NOW)).rejects.toBe(error);
    expect(db.transaction).toHaveBeenCalledTimes(2);
  });

  it("any other error is thrown at once: a lock wait timeout (1205), a connection error, a missing table", async () => {
    for (const error of [
      Object.assign(new Error("x"), { errno: 1205 }),
      Object.assign(new Error("x"), { code: "P2028" }),
      Object.assign(new Error("x"), { code: "ECONNREFUSED" }),
      Object.assign(new Error("x"), { code: "P2010", meta: { code: "1146" } })
    ]) {
      db.transaction.mockReset();
      db.transaction.mockImplementation(fails(error));
      await expect(hrDbCounterBackend.increment("hr-test:org:u3", 60_000, NOW)).rejects.toBe(error);
      expect(db.transaction).toHaveBeenCalledTimes(1);
    }
  });
});

describe("the sweep locks rows in the increment's order", () => {
  const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join("?");

  it("reads the expired keys with a plain (non-locking) read, then deletes them by primary key, still only if expired", async () => {
    db.queryRaw.mockResolvedValueOnce([{ key: "a" }, { key: "b" }]);
    db.executeRaw.mockResolvedValueOnce(2);
    await expect(hrDbCounterBackend.sweepExpired(NOW, 500)).resolves.toBe(2);
    const select = sqlOf(db.queryRaw.mock.calls[0]);
    expect(select).toMatch(/SELECT `key` FROM `HrRateLimitCounter` WHERE `resetAt` <= \?/);
    expect(select).not.toMatch(/FOR UPDATE|LOCK IN SHARE MODE|FOR SHARE/i);
    const del = sqlOf(db.executeRaw.mock.calls[0]);
    expect(del).toMatch(/DELETE FROM `HrRateLimitCounter` WHERE `key` IN \(\?\) AND `resetAt` <= \?/);
  });

  it("deletes nothing when no window has ended", async () => {
    db.queryRaw.mockResolvedValueOnce([]);
    await expect(hrDbCounterBackend.sweepExpired(NOW, 500)).resolves.toBe(0);
    expect(db.executeRaw).not.toHaveBeenCalled();
  });
});
