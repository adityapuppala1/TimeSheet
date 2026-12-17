/**
 * 7.0.0 policy scopes and work sites. A leave type or holiday calendar may be scoped to sites
 * (scopeSiteIds, a JSON list). The list is only ever made of ids of existing AttendanceSite rows:
 *
 *   - on save, an unknown id is refused with 422 (a typo or a stale id would silently scope the
 *     policy to nobody);
 *   - when a site is deleted, its id is removed from every scope list in the same transaction. A
 *     list left empty becomes NULL (everyone on that axis), like an empty list on save.
 *
 * HRMS plan 3b (D6): a company policy's scope (HrCompanyPolicy.scopeSiteIds) is the third list, with one
 * difference. For a leave type an emptied list means "everyone", which is harmless; for a policy it would
 * WIDEN who is asked to accept it (a privacy problem). So when a site delete empties a policy's site axis, the
 * policy keeps the remaining (empty) list AND is archived in the same transaction (asked of nobody; HR must
 * set a scope before restoring it), with an `hr.policy_archived` audit row { policyId, siteId, reason:
 * "site_removed" }. A policy that keeps other sites only loses the id, audited `hr.policy_updated`
 * { policyId, siteId, fields: ["scope"], reason: "site_removed" } (`fields`, as every other hr.policy_updated row). The actor
 * is the admin deleting the site.
 * The site delete is never refused. Ids are compared case-insensitively, as the database compares them.
 *
 * LOCK ORDER (plan 3b D15 and the 3a header rules), in deleteSiteAndScopes, the site delete's one transaction:
 *   1. the scoped POLICY rows FOR UPDATE (ascending id, the scope read by that locking SELECT itself, so a
 *      concurrent edit of the scope is never overwritten);
 *   2. the AttendanceSite delete, whose ON DELETE SET NULL on User.siteId X-locks the site's User rows;
 *   3. the leave type and calendar updates, the policy updates (rows already locked) and the audit rows (whose
 *      foreign key share-locks the actor's User row).
 * So a policy row is locked before any User row, as publish, edit, archive and accept do (deleting the site first
 * would lock User before policy: the reverse order, a deadlock). No HrDocumentType row is touched, and no policy
 * path locks an AttendanceSite row (they only read sites).
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { auditTx } from "./audit.service.js";
import { scopeList } from "./leave-calc.js";

type Db = Pick<typeof prisma, "attendanceSite" | "leaveType" | "holidayCalendar" | "hrCompanyPolicy" | "auditLog" | "$queryRaw">;
/** A scoped POLICY row as the locking SELECT returns it. */
type LockedPolicy = { id: string; scopeSiteIds: unknown; archivedAt: Date | null };

/** The audit entity of the policy library's rows (hr-policy-library/policy.service.ts HR_POLICY_ENTITY; not imported, so
 *  this module, which leave and attendance code import, does not pull in the policy library). */
const HR_POLICY_ENTITY = "HrCompanyPolicy";
const SITE_REMOVED = "site_removed";

/** A JSON column as $queryRaw returns it: parsed (MySQL JSON) or text (MariaDB LONGTEXT). Unparseable text is no list. */
function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

/** Refuses (422) a scope list naming a site that does not exist. Undefined / null / empty pass. */
export async function assertKnownScopeSites(ids: readonly string[] | null | undefined, db: Pick<Db, "attendanceSite"> = prisma): Promise<void> {
  const wanted = [...new Set(ids ?? [])];
  if (wanted.length === 0) return;
  const found = await db.attendanceSite.findMany({ where: { id: { in: wanted } }, select: { id: true } });
  const known = new Set(found.map((s) => s.id));
  const unknown = wanted.filter((id) => !known.has(id));
  if (unknown.length) throw new AppError(422, `Unknown work site: ${unknown.join(", ")}.`, { code: "UNKNOWN_SITE", details: { siteIds: unknown } });
}

/** Deletes a work site and removes its id from every scope, in the caller's transaction and in the header's lock order (the
 *  policy rows FIRST, then the site delete). `actorId` is the admin deleting the site. Returns the sites deleted (0: unknown id,
 *  nothing changed). */
export async function deleteSiteAndScopes(siteId: string, db: Db = prisma, actorId?: string): Promise<number> {
  const locked = await lockScopedHrPolicies(db);
  const deleted = await db.attendanceSite.deleteMany({ where: { id: siteId } });
  if (deleted.count > 0) await stripSiteFromScopes(siteId, db, actorId, locked);
  return deleted.count;
}

/** Removes a deleted site's id from every leave type, holiday calendar and HR company policy scope (a policy whose site axis
 *  empties is archived instead of widened; see the header). `actorId` is the admin deleting the site (the policy audit rows'
 *  actor). Returns rows changed. The site delete itself uses deleteSiteAndScopes (the lock order). */
export async function removeSiteFromScopes(siteId: string, db: Db = prisma, actorId?: string): Promise<number> {
  return stripSiteFromScopes(siteId, db, actorId, await lockScopedHrPolicies(db));
}

/** Step 1 of the header's lock order: the scoped POLICY rows FOR UPDATE, ascending id. */
async function lockScopedHrPolicies(db: Db): Promise<LockedPolicy[]> {
  return db.$queryRaw<LockedPolicy[]>`
    SELECT id, scopeSiteIds, archivedAt FROM \`HrCompanyPolicy\` WHERE kind = 'POLICY' AND scopeSiteIds IS NOT NULL ORDER BY id FOR UPDATE`;
}

async function stripSiteFromScopes(siteId: string, db: Db, actorId: string | undefined, lockedPolicies: readonly LockedPolicy[]): Promise<number> {
  const target = siteId.toLowerCase();
  const names = (list: unknown) => scopeList(list).some((id) => id.toLowerCase() === target);
  const remaining = (list: unknown) => scopeList(list).filter((id) => id.toLowerCase() !== target);
  const strip = (list: unknown) => {
    const next = remaining(list);
    return next.length ? next : Prisma.DbNull;
  };
  let changed = 0;
  const types = await db.leaveType.findMany({ select: { id: true, scopeSiteIds: true } });
  for (const t of types) {
    if (!names(t.scopeSiteIds)) continue;
    await db.leaveType.update({ where: { id: t.id }, data: { scopeSiteIds: strip(t.scopeSiteIds) } });
    changed += 1;
  }
  const calendars = await db.holidayCalendar.findMany({ select: { id: true, scopeSiteIds: true } });
  for (const c of calendars) {
    if (!names(c.scopeSiteIds)) continue;
    await db.holidayCalendar.update({ where: { id: c.id }, data: { scopeSiteIds: strip(c.scopeSiteIds) } });
    changed += 1;
  }
  changed += await removeSiteFromHrPolicyScopes(db, siteId, lockedPolicies, names, remaining, actorId);
  return changed;
}

/** The policy part (header): over the rows already locked (and read) by lockScopedHrPolicies, strip the id, and archive a policy whose
 *  site axis empties. Audit rows carry ids only. */
async function removeSiteFromHrPolicyScopes(
  db: Db,
  siteId: string,
  rows: readonly LockedPolicy[],
  names: (list: unknown) => boolean,
  remaining: (list: unknown) => string[],
  actorId: string | undefined
): Promise<number> {
  const tx = db as unknown as Prisma.TransactionClient;
  let changed = 0;
  for (const row of rows) {
    const scope = jsonValue(row.scopeSiteIds);
    if (!names(scope)) continue;
    const left = remaining(scope);
    if (left.length === 0 && row.archivedAt === null) {
      // Never widen: an emptied site list would mean "everyone". Archived, it is asked of nobody (D5).
      await db.hrCompanyPolicy.update({ where: { id: row.id }, data: { scopeSiteIds: left, archivedAt: new Date() } });
      await auditTx(tx, actorId, "hr.policy_archived", HR_POLICY_ENTITY, row.id, { policyId: row.id, siteId, reason: SITE_REMOVED });
    } else {
      // Other sites remain, or the policy is already archived (asked of nobody): only the id goes.
      await db.hrCompanyPolicy.update({ where: { id: row.id }, data: { scopeSiteIds: left } });
      await auditTx(tx, actorId, "hr.policy_updated", HR_POLICY_ENTITY, row.id, { policyId: row.id, siteId, fields: ["scope"], reason: SITE_REMOVED });
    }
    changed += 1;
  }
  return changed;
}
