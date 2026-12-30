/** Its own file, not the HR change engine: the AI tab's switches need it too, and AI code may not import that engine (hr-documents-ai-boundary.test.ts). */
const PRISMA_CONTENTION = new Set(["P2028", "P2034"]);
/** MySQL/MariaDB 1213 (deadlock, rolled back), 1205 (lock wait timeout, and NOWAIT on MariaDB) and 3572 (NOWAIT on MySQL). */
const MYSQL_CONTENTION = new Set([1213, 1205, 3572]);

/** The driver's own: no connection of the pool became free in time. */
const POOL_TIMEOUT = 45028;

/**
 * Did this fail because no connection became free in time? P2028 says so only of a transaction that never began: the caller knows
 * that (`begun`), because one that ran out of its own time has the same code. Reads codes only, never a message.
 */
export function isOutOfConnections(error: unknown, begun: boolean, depth = 0): boolean {
  if (depth > 4 || error === null || typeof error !== "object") return false;
  const e = error as { code?: unknown; errno?: unknown; originalCode?: unknown; cause?: unknown; meta?: { driverAdapterError?: unknown } };
  if (!begun && e.code === "P2028") return true;
  if ([e.errno, e.originalCode].some((v) => Number(v) === POOL_TIMEOUT)) return true;
  return isOutOfConnections(e.cause, begun, depth + 1) || isOutOfConnections(e.meta?.driverAdapterError, begun, depth + 1);
}

/**
 * Is this a transaction lost to contention rather than a fault: Prisma P2028 (the transaction timed
 * out or closed waiting) or P2034 (write conflict or deadlock), or the driver's MySQL 1213 / 1205 / 3572,
 * however Prisma wrapped it (a raw query's P2010 carries the driver error in meta.driverAdapterError;
 * a driver adapter error carries it in cause). Reads codes only, never a message.
 */
export function isHrLockContention(error: unknown, depth = 0): boolean {
  if (depth > 4 || error === null || typeof error !== "object") return false;
  const e = error as { code?: unknown; errno?: unknown; originalCode?: unknown; kind?: unknown; cause?: unknown; meta?: { driverAdapterError?: unknown } };
  if (typeof e.code === "string" && PRISMA_CONTENTION.has(e.code)) return true;
  if (e.kind === "TransactionWriteConflict") return true;
  if ([e.errno, e.code, e.originalCode].some((v) => (typeof v === "number" || typeof v === "string") && MYSQL_CONTENTION.has(Number(v)))) return true;
  return isHrLockContention(e.cause, depth + 1) || isHrLockContention(e.meta?.driverAdapterError, depth + 1);
}
