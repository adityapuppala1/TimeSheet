/**
 * The seam between config/prisma.ts's write hook and Buddy Chat's open connections, as doc-index-hook.ts is for Ask AI: a sign-out, a
 * closed account or a new role is written from some twenty files, and none of them has to know that somebody's connection must end.
 *
 * It says WHO MAY be concerned, never what is true now: it can come before the transaction commits, and also for one that fails. The
 * listener reads again. Without a listener nothing happens.
 */
export interface AccountChange {
  orgId: string;
  userIds: string[];
  sessionIds: string[];
  /** The write named neither: it can be anybody. */
  anybody: boolean;
}
type Listener = (change: AccountChange) => void;
let listener: Listener | null = null;

export function setAccountChangeListener(fn: Listener | null): void {
  listener = fn;
}

/** The columns that decide whether somebody may stay connected. */
const USER_COLUMNS = ["status", "deletedAt", "accountType", "roleId", "role", "isAgent"];
const DELETES = new Set(["delete", "deleteMany"]);
const UPDATES = new Set(["update", "updateMany", "updateManyAndReturn", "upsert"]);

interface WriteArgs {
  where?: Record<string, unknown>;
  data?: Record<string, unknown>;
  update?: Record<string, unknown>;
}

function namedIds(value: unknown): string[] {
  if (typeof value === "string") return [value];
  const list = (value as { in?: unknown } | null | undefined)?.in;
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === "string") : [];
}

function matters(model: "user" | "session", operation: string, args: WriteArgs): boolean {
  if (DELETES.has(operation)) return true;
  if (!UPDATES.has(operation)) return false;
  const data = args.data ?? args.update ?? {};
  return model === "session" ? Boolean(data.revokedAt) : USER_COLUMNS.some((column) => data[column] !== undefined);
}

export function notifyAccountWrite(orgId: string, model: "user" | "session", operation: string, input: unknown): void {
  const args = (input ?? {}) as WriteArgs;
  if (!listener || !matters(model, operation, args)) return;
  const ids = namedIds(args.where?.id);
  const userIds = model === "user" ? ids : namedIds(args.where?.userId);
  const sessionIds = model === "session" ? ids : [];
  try {
    listener({ orgId, userIds, sessionIds, anybody: userIds.length + sessionIds.length === 0 });
  } catch {
    console.warn("[account-change] the listener failed.");
  }
}
