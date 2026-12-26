/** Its own file, not the HR change engine: the AI tab's switches need it too, and AI code may not import that engine (hr-documents-ai-boundary.test.ts). */
const PRISMA_CONTENTION = new Set(["P2028", "P2034"]);
/** MySQL/MariaDB 1213 (deadlock, rolled back) and 1205 (lock wait timeout). */
const MYSQL_CONTENTION = new Set([1213, 1205]);

/**
 * Is this a transaction lost to contention rather than a fault: Prisma P2028 (the transaction timed
 * out or closed waiting) or P2034 (write conflict or deadlock), or the driver's MySQL 1213 / 1205,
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
