/**
 * HRMS known-gap fix A3 (docs/superpowers/plans/2026-12-16-hrms-gap-fixes.md): the shared counter behind every HR rate
 * limit (middleware/hr-shared-rate-limit.ts) and behind the data access log's "one opened row per viewer, record and hour"
 * (services/hr-access-report/record-views.ts).
 *
 * WHY A TABLE: the HR limiters used express-rate-limit's in-memory store, so each API replica kept its own count and N
 * replicas meant N times the allowance. There is no Redis in this codebase, so the count lives in the tenant database:
 * `HrRateLimitCounter`, one row per key.
 *
 * THE WINDOW opens at a key's first hit and lasts `windowMs` (the in-memory store it replaces did the same, so no limit's
 * meaning changed): `hits` counts inside the window ending at `resetAt`; the first hit after `resetAt` starts a new window.
 *
 * ATOMIC under concurrency, across replicas: one INSERT ... ON DUPLICATE KEY UPDATE (the row's X lock serialises every
 * writer of that key), then a locking read of the row inside the SAME transaction, so each caller reads exactly the count
 * its own hit produced (n concurrent hits on one key read 1..n, each once). In the UPDATE, `hits` is assigned before
 * `resetAt`, so both IFs read the row's OLD resetAt (MySQL and MariaDB evaluate the assignments left to right).
 *
 * TENANT-SAFE: the table is a tenant table (the `prisma` proxy resolves the request's workspace database), and every key
 * carries the org id besides. A key longer than the column (191) is stored as `sha256:<hex>`.
 *
 * DEADLOCK (review fix): an increment on an expired key and a sweep can meet on the same row. The sweep reads the expired keys
 * with a plain read and deletes them BY PRIMARY KEY, so it locks in the increment's order (primary key, then the resetAt
 * index), and an increment that still loses a deadlock (MySQL 1213 / Prisma P2034: rolled back, nothing written) is retried
 * ONCE. A second deadlock, or any other error (1205 lock wait included), is thrown.
 *
 * EXPIRY: a row past its resetAt is dead weight. The limiter deletes a bounded batch of them at most every
 * SWEEP_INTERVAL_MS per workspace per process (in the background, never in the request's way), and the nightly access log
 * worker sweeps whatever is left (workers/hr-access-log-retention.worker.ts).
 *
 * FAILURE: this file only throws. Whether a failure lets the request through (fail open) or refuses it (fail closed) is the
 * limiter's decision (middleware/hr-shared-rate-limit.ts).
 *
 * UNDER THE TEST RUNNER (process.env.VITEST) the default backend is an in-memory one with the same semantics, because the
 * unit tier never has a database (vitest.config.ts points DATABASE_URL at nothing). The integration tier switches to the
 * real table with setHrRateLimitCounterBackend("db") and pins the SQL on MySQL/MariaDB. Production never runs under VITEST.
 */
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { tenantContext } from "../config/tenant-context.js";
import { runInBackground } from "../utils/run-in-background.js";

/** The column width of HrRateLimitCounter.key. */
export const HR_RATE_LIMIT_KEY_MAX = 191;
/** How often (per workspace, per process) an increment also clears a batch of expired rows. */
export const HR_RATE_LIMIT_SWEEP_INTERVAL_MS = 10 * 60_000;
/** Expired rows one lazy sweep deletes. */
export const HR_RATE_LIMIT_SWEEP_BATCH = 1000;

export interface HrCounterHit {
  /** Hits in the current window, this one included. */
  hits: number;
  /** When the current window ends. */
  resetAt: Date;
}

export interface HrCounterBackend {
  readonly kind: "db" | "memory";
  increment(key: string, windowMs: number, now: Date): Promise<HrCounterHit>;
  /** Takes one hit back from the current window (express-rate-limit's skipFailedRequests); never below 0. */
  decrement(key: string, now: Date): Promise<void>;
  /** Forgets the key. */
  reset(key: string): Promise<void>;
  /** Forgets the window that ends at `resetAt`, and leaves a newer one of the same key alone. */
  resetWindow(key: string, resetAt: Date): Promise<void>;
  get(key: string, now: Date): Promise<HrCounterHit | null>;
  /** Deletes up to `limit` rows whose window has ended; returns how many. */
  sweepExpired(now: Date, limit: number): Promise<number>;
}

/** The stored key: the key itself, or a sha256 of it when it would not fit the column. */
export function hrCounterStoredKey(key: string): string {
  return key.length <= HR_RATE_LIMIT_KEY_MAX ? key : `sha256:${createHash("sha256").update(key, "utf8").digest("hex")}`;
}

/* ------------------------------------------------------------------ *
 * The database backend
 * ------------------------------------------------------------------ */

interface CounterRow {
  hits: number | bigint;
  resetAt: Date | string;
}

const toHit = (row: CounterRow): HrCounterHit => ({ hits: Number(row.hits), resetAt: row.resetAt instanceof Date ? row.resetAt : new Date(row.resetAt) });

/** `prisma` lazily: a unit test that mocks config/prisma.js must not meet a real client imported before its mock. */
const db = async () => (await import("../config/prisma.js")).prisma;

const lastSweepByOrg = new Map<string, number>();

/**
 * A transaction InnoDB rolled back as a deadlock victim (nothing written, safe to run again): Prisma P2034, or MySQL 1213
 * however Prisma wrapped it (a raw query's P2010 carries it in meta.code or meta.driverAdapterError, an adapter error in cause).
 * Codes only, never a message. NOT 1205 (lock wait timeout) or P2028: those already waited their full time.
 */
export function isHrCounterDeadlock(error: unknown, depth = 0): boolean {
  if (depth > 4 || error === null || typeof error !== "object") return false;
  const e = error as { code?: unknown; errno?: unknown; cause?: unknown; meta?: { code?: unknown; driverAdapterError?: unknown } };
  if (e.code === "P2034") return true;
  if ([e.errno, e.code, e.meta?.code].some((v) => (typeof v === "number" || typeof v === "string") && Number(v) === 1213)) return true;
  return isHrCounterDeadlock(e.cause, depth + 1) || isHrCounterDeadlock(e.meta?.driverAdapterError, depth + 1);
}

function maybeSweep(backend: HrCounterBackend, now: Date): void {
  const org = tenantContext.getStore()?.orgId;
  if (!org) return;
  const last = lastSweepByOrg.get(org) ?? 0;
  if (now.getTime() - last < HR_RATE_LIMIT_SWEEP_INTERVAL_MS) return;
  lastSweepByOrg.set(org, now.getTime());
  runInBackground(backend.sweepExpired(now, HR_RATE_LIMIT_SWEEP_BATCH), "hr-rate-limit-sweep");
}

export const hrDbCounterBackend: HrCounterBackend = {
  kind: "db",
  async increment(key, windowMs, now) {
    const stored = hrCounterStoredKey(key);
    const resetAt = new Date(now.getTime() + windowMs);
    const prisma = await db();
    const once = () =>
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`INSERT INTO \`HrRateLimitCounter\` (\`key\`, \`hits\`, \`resetAt\`) VALUES (${stored}, 1, ${resetAt})
          ON DUPLICATE KEY UPDATE
            \`hits\` = IF(\`resetAt\` <= ${now}, 1, \`hits\` + 1),
            \`resetAt\` = IF(\`resetAt\` <= ${now}, ${resetAt}, \`resetAt\`)`;
        const rows = await tx.$queryRaw<CounterRow[]>`SELECT \`hits\`, \`resetAt\` FROM \`HrRateLimitCounter\` WHERE \`key\` = ${stored} FOR UPDATE`;
        if (rows.length !== 1) throw new Error("HR_RATE_LIMIT_ROW_MISSING");
        return toHit(rows[0]);
      });
    let hit: HrCounterHit;
    try {
      hit = await once();
    } catch (error) {
      // A deadlock victim was rolled back with nothing written: run it once more (see the header).
      if (!isHrCounterDeadlock(error)) throw error;
      hit = await once();
    }
    maybeSweep(hrDbCounterBackend, now);
    return hit;
  },
  async decrement(key, now) {
    const prisma = await db();
    await prisma.$executeRaw`UPDATE \`HrRateLimitCounter\` SET \`hits\` = GREATEST(\`hits\` - 1, 0) WHERE \`key\` = ${hrCounterStoredKey(key)} AND \`resetAt\` > ${now}`;
  },
  async reset(key) {
    const prisma = await db();
    await prisma.$executeRaw`DELETE FROM \`HrRateLimitCounter\` WHERE \`key\` = ${hrCounterStoredKey(key)}`;
  },
  async resetWindow(key, resetAt) {
    const prisma = await db();
    await prisma.$executeRaw`DELETE FROM \`HrRateLimitCounter\` WHERE \`key\` = ${hrCounterStoredKey(key)} AND \`resetAt\` = ${resetAt}`;
  },
  async get(key, now) {
    const prisma = await db();
    const rows = await prisma.$queryRaw<CounterRow[]>`SELECT \`hits\`, \`resetAt\` FROM \`HrRateLimitCounter\` WHERE \`key\` = ${hrCounterStoredKey(key)} AND \`resetAt\` > ${now}`;
    return rows.length === 1 ? toHit(rows[0]) : null;
  },
  async sweepExpired(now, limit) {
    const prisma = await db();
    const bounded = Math.max(1, Math.floor(limit));
    // A plain read of the ended keys, then a delete BY PRIMARY KEY (re-checked): locks in the increment's order (header).
    const ended = await prisma.$queryRaw<Array<{ key: string }>>`SELECT \`key\` FROM \`HrRateLimitCounter\` WHERE \`resetAt\` <= ${now} ORDER BY \`key\` LIMIT ${bounded}`;
    if (ended.length === 0) return 0;
    const keys = Prisma.join(ended.map((r) => r.key));
    return Number(await prisma.$executeRaw`DELETE FROM \`HrRateLimitCounter\` WHERE \`key\` IN (${keys}) AND \`resetAt\` <= ${now}`);
  }
};

/* ------------------------------------------------------------------ *
 * The in-memory backend (the test runner's default; same semantics)
 * ------------------------------------------------------------------ */

const memory = new Map<string, { hits: number; resetAt: number }>();

export const hrMemoryCounterBackend: HrCounterBackend = {
  kind: "memory",
  async increment(key, windowMs, now) {
    const stored = hrCounterStoredKey(key);
    const t = now.getTime();
    const row = memory.get(stored);
    const next = row && row.resetAt > t ? { hits: row.hits + 1, resetAt: row.resetAt } : { hits: 1, resetAt: t + windowMs };
    memory.set(stored, next);
    return { hits: next.hits, resetAt: new Date(next.resetAt) };
  },
  async decrement(key, now) {
    const stored = hrCounterStoredKey(key);
    const row = memory.get(stored);
    if (row && row.resetAt > now.getTime()) row.hits = Math.max(row.hits - 1, 0);
  },
  async reset(key) {
    memory.delete(hrCounterStoredKey(key));
  },
  async resetWindow(key, resetAt) {
    const stored = hrCounterStoredKey(key);
    if (memory.get(stored)?.resetAt === resetAt.getTime()) memory.delete(stored);
  },
  async get(key, now) {
    const row = memory.get(hrCounterStoredKey(key));
    return row && row.resetAt > now.getTime() ? { hits: row.hits, resetAt: new Date(row.resetAt) } : null;
  },
  async sweepExpired(now, limit) {
    let deleted = 0;
    for (const [key, row] of memory) {
      if (deleted >= limit) break;
      if (row.resetAt <= now.getTime()) {
        memory.delete(key);
        deleted += 1;
      }
    }
    return deleted;
  }
};

/* ------------------------------------------------------------------ *
 * The active backend
 * ------------------------------------------------------------------ */

let active: HrCounterBackend | null = null;

/** The backend in use: the database, except under the test runner (see the header). */
export function hrRateLimitCounter(): HrCounterBackend {
  active ??= process.env.VITEST ? hrMemoryCounterBackend : hrDbCounterBackend;
  return active;
}

/** Tests only: pick the backend ("db" in the integration tier, or a fake that fails), and clear the in-memory one. */
export function setHrRateLimitCounterBackend(kind: "db" | "memory" | HrCounterBackend): void {
  if (kind === "db") active = hrDbCounterBackend;
  else if (kind === "memory") active = hrMemoryCounterBackend;
  else active = kind;
  memory.clear();
  lastSweepByOrg.clear();
}
