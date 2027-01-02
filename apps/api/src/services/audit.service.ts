/**
 * WHAT: `audit()` — writes one row to the tenant `AuditLog` table.
 * WHY: every administrative/approval/AI action in this app should leave a trail, and a
 * per-entity Activity tab (tickets, in particular) is just this same log filtered to one
 * `entityId` — so a single generic write function here backs both the admin audit-log page and
 * every entity's own Activity tab, rather than maintaining two separate logging mechanisms.
 * WHO calls this: dozens of call sites across controllers/services whenever something
 * noteworthy happens (e.g. `settings.sso_updated`, `chat_intake.ticket_created`,
 * `user.profile_updated`).
 *
 * WHY THE SIXTH PARAMETER IS OPTIONAL AND POSITIONAL-LAST: there are ~181 call sites and they all
 * pass positionally. Changing the first five — or moving to an options object — would be a
 * mechanical edit of every one of them, and a mechanical edit of 181 sites is how a subtly wrong
 * `entityId` gets introduced somewhere nobody looks again. So the signature only ever grows at the
 * end, and every existing call keeps its exact meaning.
 *
 * WHY `actorType` EXISTS AT ALL: `actorId` used to be `undefined` for anything without a human in
 * the loop — email intake, chat intake, the SLA sweeps, the security ingest, a guest holding an
 * approval link. All of them collapsed to one indistinguishable NULL, and telling them apart meant
 * string-matching the `action` column. That was survivable while every write ultimately traced to
 * a person. It is not survivable once the product acts on its own: "what did the machine change,
 * and on whose authority" has to be answerable by a query.
 */
import { prisma } from "../config/prisma.js";
import { tenantContext } from "../config/tenant-context.js";
import type { AuditActorType, Prisma } from "@prisma/client";

/**
 * HRMS gap fix A1: what an `hr.*` row gains from the request being served (config/request-provenance.ts): the person's
 * device (AuditLog.userAgent, sanitised) and, when the caller passed no IP, the request's IP. Only for a USER actor with an
 * id (a system row written inside someone's request is not that person's), never for a non-HR row, and nothing outside a
 * request (a worker tick has no `request` on its context). An IP the caller passed always wins.
 */
function hrRequestProvenance(actorId: string | undefined, action: string, provenance: AuditProvenance | undefined): { ipAddress?: string; userAgent?: string } {
  if (!action.startsWith("hr.") || !actorId || (provenance?.actorType && provenance.actorType !== "USER")) return {};
  const request = tenantContext.getStore()?.request;
  if (!request) return {};
  return {
    ...(!provenance?.ipAddress && request.ip ? { ipAddress: request.ip } : {}),
    ...(request.userAgent ? { userAgent: request.userAgent } : {})
  };
}

/** The button of a notification (services/push/approve.ts) has no screen behind it, so the row says where it was pressed, and from which address. */
function pressedElsewhere(actorId: string | undefined, provenance: AuditProvenance | undefined): { actorLabel?: string; ipAddress?: string } {
  const context = tenantContext.getStore();
  if (!context?.pressed || context.pressed.userId !== actorId) return {};
  return { actorLabel: provenance?.actorLabel ?? context.pressed.label, ...(provenance?.ipAddress || !context.request?.ip ? {} : { ipAddress: context.request.ip }) };
}

/**
 * Everything about a write that is not "who, what, which row".
 *
 * `actorId` and `actorType` answer different questions and are both worth recording: an agent run
 * writes the DELEGATING PERSON as `actorId` (because that is whose permissions were checked) and
 * `AGENT` as `actorType` (because that person did not press anything). Reading only one of them
 * gives a true but incomplete answer, which is why neither is derived from the other.
 */
export interface AuditProvenance {
  /** Defaults to USER — see the schema comment for why that default is load-bearing. */
  actorType?: AuditActorType;
  /** "email-intake", "agent:schedule_adjustment", "sla-sweep". */
  actorLabel?: string;
  /** The state before and after. Only worth passing where a diff is meaningful. */
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
  /** Which model call and which agent run caused this. Plain strings, not FKs — the interactions
   *  they name are pruned on the workspace's AI retention schedule and this must outlive them. */
  aiInteractionId?: string;
  agentRunId?: string;
  /** The column has existed since the first migration and has never once been written. Callers
   *  that have a request in hand should pass `req.ip` — an audit row for an administrative change
   *  is exactly where "from where" matters. */
  ipAddress?: string;
}

export async function audit(
  actorId: string | undefined,
  action: string,
  entity: string,
  entityId?: string,
  metadata?: object,
  provenance?: AuditProvenance
) {
  await auditTx(prisma, actorId, action, entity, entityId, metadata, provenance);
}

/**
 * `audit()` inside a caller's transaction: the row commits or rolls back with the change it
 * records. For writes where "changed but not audited" must be impossible (the HR maker-checker
 * engine, services/hr-change/): a failed audit write aborts the change, and a refused change leaves
 * no audit row behind.
 */
export async function auditTx(
  tx: Prisma.TransactionClient,
  actorId: string | undefined,
  action: string,
  entity: string,
  entityId?: string,
  metadata?: object,
  provenance?: AuditProvenance
): Promise<void> {
  await tx.auditLog.create({
    data: {
      actorId,
      action,
      entity,
      entityId,
      metadata,
      // Spreading `undefined` contributes nothing, so an absent provenance writes exactly the row
      // this function produced before the parameter existed.
      ...provenance,
      ...hrRequestProvenance(actorId, action, provenance),
      ...pressedElsewhere(actorId, provenance)
    }
  });
}

/** Rows per INSERT for auditManyTx: well under MySQL's placeholder limit (65535) at ~8 columns a row. */
const AUDIT_MANY_CHUNK = 1000;

/**
 * HRMS gap fix C4 (review): `auditTx()` for the SAME action and metadata on many rows of one entity, one INSERT per 1000 rows,
 * so a bulk change (the probation-length freeze) does not make one round trip per person inside its transaction. Each row is
 * exactly what `auditTx()` would write (the same provenance and request provenance). `metadata` can be a function of the row's id.
 */
export async function auditManyTx(
  tx: Prisma.TransactionClient,
  actorId: string | undefined,
  action: string,
  entity: string,
  entityIds: readonly string[],
  metadata?: Prisma.InputJsonValue | ((entityId: string) => Prisma.InputJsonValue),
  provenance?: AuditProvenance
): Promise<void> {
  const extra = { ...provenance, ...hrRequestProvenance(actorId, action, provenance), ...pressedElsewhere(actorId, provenance) };
  for (let i = 0; i < entityIds.length; i += AUDIT_MANY_CHUNK) {
    await tx.auditLog.createMany({ data: entityIds.slice(i, i + AUDIT_MANY_CHUNK).map((entityId) => ({ actorId, action, entity, entityId, metadata: typeof metadata === "function" ? metadata(entityId) : metadata, ...extra })) });
  }
}
