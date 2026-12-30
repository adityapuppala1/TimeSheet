/**
 * HRMS known-gap fix A3: the shared HR rate-limit counter (services/hr-rate-limit-counter.ts) against REAL MySQL/MariaDB (the
 * throwaway `<db>_test` tenant database). What only a real database can prove:
 *   - the migration built HrRateLimitCounter with `key` as the primary key;
 *   - ATOMIC under concurrency: n hits on one key at once, through separate pooled connections, read back 1..n, each exactly
 *     once, and the row holds n (the INSERT ... ON DUPLICATE KEY UPDATE and the locking read in one transaction);
 *   - the window: a hit after resetAt starts a new window (the IFs read the row's old resetAt);
 *   - decrement never goes below 0 and only inside the window; reset forgets the key; the sweep deletes only ended windows;
 *   - two workspaces never share a counter (keys carry the org id) and a long key is stored hashed.
 * Each test uses its own keys and removes them.
 */
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { runInTenant } from "../helpers/tenant-context.js";

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { hrRateLimitCounter, hrCounterStoredKey, setHrRateLimitCounterBackend } = await import("../../src/services/hr-rate-limit-counter.js");

const RUN = randomUUID().slice(0, 8);
let tenant: PrismaClient;
const run = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, "org-counter-it", "counter-it");
const key = (name: string) => `hr-it-${RUN}:${name}`;

beforeAll(async () => {
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  setHrRateLimitCounterBackend("db");
});

afterAll(async () => {
  setHrRateLimitCounterBackend("memory");
  if (!tenant) return;
  await tenant.$executeRawUnsafe(`DELETE FROM HrRateLimitCounter WHERE \`key\` LIKE 'hr-it-${RUN}:%' OR \`key\` LIKE 'sha256:%'`);
  await tenant.$disconnect();
});

describe("the table", () => {
  it("has key as its primary key and an index on resetAt", async () => {
    const idx = await tenant.$queryRaw<Array<{ i: string; c: string }>>`
      SELECT INDEX_NAME AS i, COLUMN_NAME AS c FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'HrRateLimitCounter' ORDER BY INDEX_NAME, SEQ_IN_INDEX`;
    expect(idx.map((r) => `${r.i}:${r.c}`).sort()).toEqual(["HrRateLimitCounter_resetAt_idx:resetAt", "PRIMARY:key"]);
  });
});

describe("atomic under concurrency", () => {
  it("40 hits at once on one key read back 1..40 each exactly once, and the row holds 40", async () => {
    const k = key("burst");
    const now = new Date();
    const hits = await run(() => Promise.all(Array.from({ length: 40 }, () => hrRateLimitCounter().increment(k, 60_000, now))));
    expect(hits.map((h) => h.hits).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_v, i) => i + 1));
    const rows = await tenant.$queryRaw<Array<{ hits: number }>>`SELECT hits FROM HrRateLimitCounter WHERE \`key\` = ${k}`;
    expect(Number(rows[0].hits)).toBe(40);
    // Every caller read the same window end.
    expect(new Set(hits.map((h) => h.resetAt.getTime())).size).toBe(1);
  });
});

describe("the window", () => {
  it("counts inside the window and starts a new one after resetAt; decrement, get, reset and the sweep", async () => {
    const k = key("window");
    const t0 = new Date("2030-01-01T10:00:00.000Z");
    const c = hrRateLimitCounter();
    const first = await run(() => c.increment(k, 60_000, t0));
    expect(first.hits).toBe(1);
    expect(first.resetAt.getTime()).toBe(t0.getTime() + 60_000);
    expect((await run(() => c.increment(k, 60_000, new Date(t0.getTime() + 59_000)))).hits).toBe(2);
    await run(() => c.decrement(k, new Date(t0.getTime() + 59_000)));
    await run(() => c.decrement(k, new Date(t0.getTime() + 59_000)));
    await run(() => c.decrement(k, new Date(t0.getTime() + 59_000)));
    expect((await run(() => c.get(k, new Date(t0.getTime() + 59_000))))?.hits).toBe(0);
    const renewed = await run(() => c.increment(k, 60_000, new Date(t0.getTime() + 60_000)));
    expect(renewed).toEqual({ hits: 1, resetAt: new Date(t0.getTime() + 120_000) });
    // The sweep deletes ended windows only.
    const other = key("live");
    await run(() => c.increment(other, 60 * 60_000, new Date(t0.getTime() + 60_000)));
    expect(await run(() => c.sweepExpired(new Date(t0.getTime() + 121_000), 1000))).toBeGreaterThanOrEqual(1);
    expect(await run(() => c.get(k, new Date(t0.getTime() + 121_000)))).toBeNull();
    expect(await run(() => c.get(other, new Date(t0.getTime() + 121_000)))).not.toBeNull();
    await run(() => c.reset(other));
    expect(await tenant.$queryRaw<unknown[]>`SELECT 1 FROM HrRateLimitCounter WHERE \`key\` = ${other}`).toEqual([]);
  });

  it("a window is forgotten by whoever opened it, and never the newer one", async () => {
    const k = key("owner");
    const c = hrRateLimitCounter();
    // To the millisecond, as the column keeps it.
    const at = (ms: number) => new Date(Date.UTC(2030, 0, 1) + ms);
    const old = await run(() => c.increment(k, 10_000, at(7)));
    const newer = await run(() => c.increment(k, 10_000, at(10_123)));
    await run(() => c.resetWindow(k, old.resetAt));
    expect((await run(() => c.get(k, at(10_200))))?.hits).toBe(1);
    await run(() => c.resetWindow(k, newer.resetAt));
    expect(await run(() => c.get(k, at(10_200)))).toBeNull();
  });

  it("two workspaces' keys never share a counter; a long key is stored hashed", async () => {
    const now = new Date();
    const c = hrRateLimitCounter();
    await run(() => c.increment(`hr-it-${RUN}:hr-reveal:org-a:u-1`, 60_000, now));
    expect((await run(() => c.increment(`hr-it-${RUN}:hr-reveal:org-b:u-1`, 60_000, now))).hits).toBe(1);
    const long = `hr-it-${RUN}:${"x".repeat(250)}`;
    expect((await run(() => c.increment(long, 60_000, now))).hits).toBe(1);
    expect((await run(() => c.increment(long, 60_000, now))).hits).toBe(2);
    const rows = await tenant.$queryRaw<Array<{ hits: number }>>`SELECT hits FROM HrRateLimitCounter WHERE \`key\` = ${hrCounterStoredKey(long)}`;
    expect(Number(rows[0].hits)).toBe(2);
  });
});
