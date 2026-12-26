/**
 * HRMS phase 8 (plan 8 Task 2): an in-memory AuditLog (and the few tables the data access log reads names from) whose
 * `findMany` / `count` EVALUATE the Prisma `where` they are given, with SQL's three-valued logic (a NULL column, or a JSON
 * path a row lacks, compares as NULL; NOT(NULL) is NULL, so the row is not returned). That lets the service tests pin
 * behaviour (which rows come back) rather than the shape of a where. Invented data only.
 *
 * Supported: AND / OR / NOT (object or array), a scalar equal, { in, notIn, startsWith, not, equals, lt, lte, gt, gte } on
 * strings, numbers and Dates, and `metadata: { path: "$.key", equals }` (with `equals: Prisma.DbNull` read as
 * `JSON_EXTRACT(...) IS NULL`: TRUE exactly when the row lacks the path, as pinned on real MySQL by the integration tier).
 * Anything else throws, so a test never passes on a clause the fake silently ignored.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

export interface FakeAuditRow {
  id: string;
  actorId: string | null;
  actorType: string;
  actorLabel: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  metadata: Record<string, unknown> | null;
  ipAddress: string | null;
  /** Gap fix A1. */
  userAgent: string | null;
  createdAt: Date;
}

type Tri = boolean | null;
type Where = Record<string, unknown>;

const and = (xs: Tri[]): Tri => (xs.includes(false) ? false : xs.includes(null) ? null : true);
const or = (xs: Tri[]): Tri => (xs.includes(true) ? true : xs.includes(null) ? null : false);
const cmp = (a: unknown, b: unknown): number => {
  const x = a instanceof Date ? a.getTime() : a;
  const y = b instanceof Date ? b.getTime() : b;
  if (typeof x === "number" && typeof y === "number") return x - y;
  return String(x) < String(y) ? -1 : String(x) > String(y) ? 1 : 0;
};
const same = (a: unknown, b: unknown) => cmp(a, b) === 0 && (a instanceof Date) === (b instanceof Date);

const KNOWN_OPS = new Set(["in", "notIn", "startsWith", "not", "equals", "lt", "lte", "gt", "gte"]);

function scalar(value: unknown, cond: unknown): Tri {
  if (cond === null) return value === null || value === undefined;
  if (value === null || value === undefined) return null;
  if (typeof cond !== "object" || cond instanceof Date) return same(value, cond);
  const c = cond as Record<string, unknown>;
  for (const key of Object.keys(c)) if (!KNOWN_OPS.has(key)) throw new Error(`access-log-world: unsupported operator ${key}`);
  const checks: Tri[] = [];
  if (c.in !== undefined) checks.push((c.in as unknown[]).some((v) => same(value, v)));
  if (c.notIn !== undefined) checks.push(!(c.notIn as unknown[]).some((v) => same(value, v)));
  if (c.startsWith !== undefined) checks.push(String(value).startsWith(String(c.startsWith)));
  if (c.not !== undefined) checks.push(!same(value, c.not));
  if (c.equals !== undefined) checks.push(same(value, c.equals));
  if (c.lt !== undefined) checks.push(cmp(value, c.lt) < 0);
  if (c.lte !== undefined) checks.push(cmp(value, c.lte) <= 0);
  if (c.gt !== undefined) checks.push(cmp(value, c.gt) > 0);
  if (c.gte !== undefined) checks.push(cmp(value, c.gte) >= 0);
  return and(checks);
}

/** A Prisma where on one row, the way MySQL would evaluate it. */
export function evaluateWhere(row: Record<string, unknown>, where: Where | undefined): Tri {
  if (!where) return true;
  return and(
    Object.entries(where).map(([key, cond]): Tri => {
      if (cond === undefined) return true;
      if (key === "AND") return and((Array.isArray(cond) ? cond : [cond]).map((w) => evaluateWhere(row, w as Where)));
      if (key === "OR") return or((cond as Where[]).map((w) => evaluateWhere(row, w)));
      if (key === "NOT") {
        const inner = and((Array.isArray(cond) ? cond : [cond]).map((w) => evaluateWhere(row, w as Where)));
        return inner === null ? null : !inner;
      }
      if (key === "metadata") {
        const { path, equals, ...rest } = cond as { path: string; equals: unknown };
        if (Object.keys(rest).length > 0 || typeof path !== "string") throw new Error("access-log-world: unsupported metadata filter");
        const meta = row.metadata as Record<string, unknown> | null;
        const value = meta?.[path.replace(/^\$\./, "")];
        if (equals === Prisma.DbNull) return value === undefined;
        return scalar(value, { equals });
      }
      return scalar(row[key], cond);
    })
  );
}

const byNewest = (a: FakeAuditRow, b: FakeAuditRow) => cmp(b.createdAt, a.createdAt) || cmp(b.id, a.id);

export interface FakeUser {
  id: string;
  name: string;
}
export interface FakePreJoiner {
  id: string;
  name: string;
  erasedAt: Date | null;
  userId: string | null;
}
export interface FakeDocument {
  id: string;
  typeId: string;
}
export interface FakeDocumentType {
  id: string;
  name: string;
}

export function accessLogWorld() {
  const state = {
    audit: [] as FakeAuditRow[],
    users: [] as FakeUser[],
    preJoiners: [] as FakePreJoiner[],
    documents: [] as FakeDocument[],
    documentTypes: [] as FakeDocumentType[],
    exits: [] as Array<{ id: string; userId: string }>,
    retentionCases: [] as Array<{ id: string; subjectUserId: string | null }>,
    /** Gap fix A5: the HrmsSettings row (null: never saved). */
    settings: null as null | { accessLogRetentionYears: unknown },
    /** Every where the service handed to auditLog.findMany / count, newest last. */
    reads: [] as Where[]
  };
  const idsIn = (where: Where | undefined): unknown[] | null => {
    const id = (where?.id ?? null) as { in?: unknown[] } | null;
    return id?.in ?? null;
  };
  const filterBy = <T extends object>(rows: T[], where: Where | undefined) => rows.filter((r) => evaluateWhere(r as Record<string, unknown>, where) === true);

  const client = {
    auditLog: {
      findMany: async (args: { where?: Where; take?: number; orderBy?: unknown }) => {
        state.reads.push(args.where ?? {});
        const rows = filterBy(state.audit, args.where).sort(byNewest);
        return (args.take === undefined ? rows : rows.slice(0, args.take)).map((r) => ({ ...r, metadata: r.metadata ? { ...r.metadata } : null }));
      },
      count: async (args: { where?: Where }) => {
        state.reads.push(args.where ?? {});
        return filterBy(state.audit, args.where).length;
      },
      create: async (args: { data: Partial<FakeAuditRow> }) => {
        const row: FakeAuditRow = {
          id: randomUUID(),
          actorId: args.data.actorId ?? null,
          actorType: args.data.actorType ?? "USER",
          actorLabel: args.data.actorLabel ?? null,
          action: String(args.data.action),
          entity: String(args.data.entity),
          entityId: args.data.entityId ?? null,
          metadata: (args.data.metadata as Record<string, unknown> | undefined) ?? null,
          ipAddress: args.data.ipAddress ?? null,
          userAgent: args.data.userAgent ?? null,
          createdAt: new Date()
        };
        state.audit.push(row);
        return row;
      },
      deleteMany: async (args: { where?: Where }) => {
        state.reads.push(args.where ?? {});
        const doomed = new Set(filterBy(state.audit, args.where).map((r) => r.id));
        state.audit = state.audit.filter((r) => !doomed.has(r.id));
        return { count: doomed.size };
      }
    },
    user: { findMany: async (args: { where?: Where }) => (idsIn(args.where) ? filterBy(state.users, args.where) : []) },
    hrPreJoiner: { findMany: async (args: { where?: Where }) => filterBy(state.preJoiners, args.where) },
    hrDocument: { findMany: async (args: { where?: Where }) => filterBy(state.documents, args.where) },
    hrDocumentType: { findMany: async (args: { where?: Where }) => filterBy(state.documentTypes, args.where) },
    hrBackgroundCheck: { findMany: async () => [] },
    hrExit: { findMany: async (args: { where?: Where }) => filterBy(state.exits, args.where) },
    hrRetentionCase: { findMany: async (args: { where?: Where }) => filterBy(state.retentionCases, args.where) },
    hrmsSettings: { findUnique: async () => (state.settings ? { ...state.settings } : null) }
  };

  let clock = Date.parse("2026-12-10T10:00:00.000Z");
  /** Adds one audit row; each call is one second older than the last unless `at` is given. */
  function add(row: Partial<FakeAuditRow> & { action: string }): FakeAuditRow {
    clock -= 1000;
    const full: FakeAuditRow = {
      id: row.id ?? randomUUID(),
      actorId: row.actorId === undefined ? "actor-hr" : row.actorId,
      actorType: row.actorType ?? "USER",
      actorLabel: row.actorLabel ?? null,
      action: row.action,
      entity: row.entity ?? "User",
      entityId: row.entityId ?? null,
      metadata: row.metadata === undefined ? null : row.metadata,
      ipAddress: row.ipAddress === undefined ? "203.0.113.7" : row.ipAddress,
      userAgent: row.userAgent === undefined ? null : row.userAgent,
      createdAt: row.createdAt ?? new Date(clock)
    };
    state.audit.push(full);
    return full;
  }

  function reset() {
    state.audit = [];
    state.users = [];
    state.preJoiners = [];
    state.documents = [];
    state.documentTypes = [];
    state.exits = [];
    state.retentionCases = [];
    state.settings = null;
    state.reads = [];
    clock = Date.parse("2026-12-10T10:00:00.000Z");
  }

  return { state, client, add, reset };
}
