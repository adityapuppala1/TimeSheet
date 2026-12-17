/**
 * WHAT: the company policy library, HR side (spec 3.5; plan 3b Task 4): the policy list with its audience
 * counts, one policy with its versions, create, edit, archive and restore, publishing the next version (a
 * file), who is still to accept and who has, the version download, and the work sites a scope may name.
 * The acceptances, the privacy notice and the publish notices are Task 5's modules beside this one.
 *
 * WITH services/hr-documents/, THE ONLY MODULE THAT NAMES HrDocument's OMITTED COLUMNS (dataKeyEnc, sha256,
 * storageKey; config/prisma.ts#TENANT_CLIENT_OMIT): it writes a version's row with them and hands that row
 * to the 3a store on download. No view ever carries them.
 *
 * THE RULES:
 *   - D1: a policy file is an HrDocument row with NO owner (userId and preJoinerId null), of the seeded
 *     COMPANY_POLICY type (found by HR_COMPANY_POLICY_TYPE_CODE, never by its name, which may be a
 *     fallback), status NOT_REQUIRED, fileName hrDocumentFileName(policy title, publish day, mime). It goes
 *     through the 3a pipeline unchanged: checkHrUpload (magic bytes, 10 MB), the scanner with the fixed
 *     label "HR policy", normaliseHrUpload (images re-encoded, metadata dropped), writeHrDocumentFile (its
 *     own data key under the HR ring, so hr:rekey rotates it). It is counted by the quota (3b D12) and
 *     never purged. Every 3a person path answers 404 for a row without an owner; this module is the only
 *     door to its bytes, and it refuses any version row whose document HAS an owner (fail closed).
 *   - D4: hr:config creates, edits, archives and publishes (403 HR_POLICY_FORBIDDEN); hr:view (or hr:config
 *     alone, as the 3a type list) reads the library, the versions and the aggregate counts; the people lists
 *     (names) are hr:view only; hr:view or hr:config downloads any version, and anyone a current version applies
 *     to may download that version. Permission keys only, never role names. No maker-checker (research table: "none, audited").
 *   - D5: a policy is created without a version (nobody is asked); each publish is the next version at once
 *     and asks everyone again; a title, description or scope edit makes no version; an archived policy is
 *     asked of nobody and refuses a new version (409 HR_POLICY_ARCHIVED), its versions and acceptances
 *     stay readable. The PRIVACY_NOTICE row is read here (getHrPolicy) but changed only by its own service:
 *     edit, archive and publish refuse it (422 HR_POLICY_KIND).
 *   - D6: who a policy applies to is policy-audience.ts, at read time, over active humans. Counts and the
 *     people lists cover active, in-scope people; a leaver's acceptance stays in the table, not in a count.
 *     A policy with no version, or archived, counts nobody as pending.
 *   - D6 scope sites: checked by policy-scope-sites.service.ts#assertKnownScopeSites (the one definition of
 *     "a known site"), but its refusal quotes the unknown ids, so this module re-throws it as the fixed
 *     422 UNKNOWN_SITE "Choose work sites from the list." (no ids, no details).
 *   - D8: writes need the documents module (assertHrmsModuleEnabled("documents")); reads and the download
 *     do not. `can` is hr:config AND documents on AND kind POLICY (publish also: not archived).
 *   - Audit rows are hr.policy_* on entity HrCompanyPolicy, metadata ids only ({ policyId }, plus the
 *     versionId and number of a publish, the changed field NAMES of an edit): never a title, a description,
 *     a change note or a file name. A download writes hr.policy_viewed BEFORE the bytes are returned (3a D13).
 *   - Gap fix D3: the same download records HrPolicyVersionOpen (viewer, version) in that one write, so "opened" means
 *     "the file was served to this person", never a client's say-so. Accepting a POLICY version needs it
 *     (acknowledgement.service.ts). A repeat download keeps the first row (createMany skipDuplicates).
 *   - D15 LOCK ORDER: publish, edit and archive take the HrCompanyPolicy row FOR UPDATE FIRST, before any
 *     other lock; then the inserts and auditTx (whose foreign key share-locks the actor's User row). No path
 *     here locks a policy row after a User row, and none locks an HrDocumentType row (the POLICY_ACK type
 *     cannot be edited, 3a D5). The publish's quota is RESERVED before the file is written (gap fix D1: the storage
 *     meter's row lock, in its own short transaction, before and outside this order); its re-check in the transaction is
 *     a plain read, and the reservation is deleted in the same commit as the rows. Two
 *     publishes of one policy serialise on the policy row, so the version number (max + 1, read after the
 *     lock at READ COMMITTED) never repeats; the (policyId, number) unique index is the backstop.
 *     Contention (1205/1213, P2028/P2034) is 409 HR_REQUEST_BUSY.
 *   - 3a D15: a publish writes the file first (its id is generated), then the rows; any transaction failure
 *     removes the file (best effort, logged by id and error code).
 *   - D16: after a publish COMMITS, policy-notices.ts tells everyone it applies to, in-app only, through
 *     runInBackground: never awaited, and nothing it does fails or delays the request.
 *   - Every refusal is fixed text that never quotes input; log lines carry ids and error codes only.
 */
import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  HR_COMPANY_POLICY_TYPE_CODE,
  hrDocumentMimes,
  hrPolicyArchiveSchema,
  hrPolicyInputSchema,
  hrPolicyVersionFieldsSchema,
  hrStrictObject,
  permissions,
  type EmploymentTypeKey,
  type HrDocumentMime,
  type HrPersonRef,
  type HrPolicyAdminView,
  type HrPolicyCounts,
  type HrPolicyDetailView,
  type HrPolicyKind as SharedHrPolicyKind,
  type HrPolicyPeoplePage,
  type HrPolicyPersonRow,
  type HrPolicyScopeOptions,
  type HrPolicyVersionView
} from "@timesheet/shared";
import { z } from "zod";
import { serverTimezone } from "../../config/env.js";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { todayKeyFor } from "../attendance-day-status.js";
import { auditTx, type AuditProvenance } from "../audit.service.js";
import { HR_TX_OPTIONS, isHrLockContention } from "../hr-change/hr-change.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { checkHrUpload, hrDocumentFileName, normaliseHrUpload } from "../hr-documents/document-file.js";
import { assertHrStorageRoom, consumeHrStorageReservation, releaseHrStorageReservation, holdWorkspaceStorageForHr, reserveHrStorage } from "../hr-documents/document-quota.js";
import type { StorageHold } from "../storage-quota.service.js";
import type { HrDocumentDownload, HrDocumentUpload } from "../hr-documents/document.service.js";
import { readHrDocumentFile, removeHrDocumentFile, writeHrDocumentFile, type SealedHrFile } from "../hr-documents/document-store.js";
import { assertHrmsModuleEnabled, getHrmsStatus } from "../hrms-settings.service.js";
import { scopeList } from "../leave-calc.js";
import { assertKnownScopeSites } from "../policy-scope-sites.service.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { assertUploadIsClean } from "../virus-scan.service.js";
import { ACTIVE_AUDIENCE_WHERE, AUDIENCE_MAX, ackStatusFor, loadAudience, policyAppliesTo, policyAudienceTest, type AudiencePerson } from "./policy-audience.js";
import { noticeHrPolicyPublished } from "./policy-notices.js";

/** The audit entity of every hr.policy_* row (entityId = the policy id). */
export const HR_POLICY_ENTITY = "HrCompanyPolicy";

/** The scanner's label (D2): fixed, because assertUploadIsClean quotes its label in its errors. */
const SCAN_LABEL = "HR policy";
/** Ids are VARCHAR(191): a longer "id" names nothing, so it is never looked up. */
const ID_MAX = 191;
const LIST_MAX = 200;
const VERSIONS_MAX = 50;
const PEOPLE_TAKE_DEFAULT = 25;
const PEOPLE_TAKE_MAX = 50;

const holds = (actor: HrActor, key: string) => actor.permissions.includes(key);
/** The library and one policy's page (titles, versions, aggregate counts): hr:view, or hr:config alone (who edits a policy reads it),
 *  as the 3a document-type list does. The people lists (names) stay hr:view only. */
const readsLibrary = (actor: HrActor) => holds(actor, permissions.HR_VIEW) || holds(actor, permissions.HR_CONFIG);
const ipOf = (actor: HrActor): AuditProvenance | undefined => (actor.ip ? { ipAddress: actor.ip } : undefined);
const validId = (id: unknown): id is string => typeof id === "string" && id !== "" && id.length <= ID_MAX;
const sameId = (a: string | null | undefined, b: string | null | undefined) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/* ------------------------------------------------------------------ *
 * Errors (fixed texts, stable codes; never a title, a name or an id)
 * ------------------------------------------------------------------ */

const writeForbidden = () => new AppError(403, "You can't change HR policies.", { code: "HR_POLICY_FORBIDDEN" });
const readForbidden = () => new AppError(403, "You can't view HR policies.", { code: "HR_POLICY_FORBIDDEN" });
const policyNotFound = () => new AppError(404, "Policy not found.", { code: "HR_POLICY_NOT_FOUND" });
const titleTaken = () => new AppError(409, "A policy with this title already exists.", { code: "HR_POLICY_EXISTS" });
const noticeRow = () => new AppError(422, "Edit the privacy notice from its own card.", { code: "HR_POLICY_KIND" });
const archivedPolicy = () => new AppError(409, "Restore this policy before publishing a new version.", { code: "HR_POLICY_ARCHIVED" });
const scopeRequired = () => new AppError(409, "Choose who this policy applies to before you restore it.", { code: "HR_POLICY_SCOPE_REQUIRED" });
const typeMissing = () =>
  new AppError(500, "The policy library isn't set up on this server. Run the tenant migrations.", { code: "HR_POLICY_TYPE_MISSING" });
const busy = () => new AppError(409, "Someone else is changing HR policies right now. Try again.", { code: "HR_REQUEST_BUSY" });
const cursorInvalid = () => new AppError(422, "This list has changed. Reload it.", { code: "HR_CURSOR_INVALID" });
const unknownSite = () => new AppError(422, "Choose work sites from the list.", { code: "UNKNOWN_SITE" });
const storedRecordInvalid = () => new AppError(500, "This policy's storage record is invalid.", { code: "HR_DOCUMENT_STORAGE_MISMATCH" });

// Task 5's modules beside this one (acknowledgements, the privacy notice) share these refusals, so a code
// never answers with two different texts.
export {
  busy as hrPolicyBusy,
  policyNotFound as hrPolicyNotFound,
  readForbidden as hrPolicyReadForbidden,
  writeForbidden as hrPolicyWriteForbidden
};

/* ------------------------------------------------------------------ *
 * Rows
 * ------------------------------------------------------------------ */

/** What every policy read selects. Exported for Task 5's modules. */
export const POLICY_SELECT = {
  id: true,
  kind: true,
  title: true,
  description: true,
  scopeEmploymentTypes: true,
  scopeSiteIds: true,
  currentVersionId: true,
  archivedAt: true
} as const satisfies Prisma.HrCompanyPolicySelect;

export type PolicyRow = Prisma.HrCompanyPolicyGetPayload<{ select: typeof POLICY_SELECT }>;

/** What every version read selects (hrPolicyVersionViews takes these rows). Exported for Task 5's modules. */
export const VERSION_SELECT = {
  id: true,
  policyId: true,
  number: true,
  documentId: true,
  body: true,
  changeNote: true,
  publishedById: true,
  publishedAt: true
} as const satisfies Prisma.HrCompanyPolicyVersionSelect;

export type HrPolicyVersionRow = Prisma.HrCompanyPolicyVersionGetPayload<{ select: typeof VERSION_SELECT }>;

/** What a version view reads of its file. Never an omitted column. */
const FILE_SELECT = { id: true, fileName: true, mime: true, sizeBytes: true } as const satisfies Prisma.HrDocumentSelect;

/* ------------------------------------------------------------------ *
 * Views
 * ------------------------------------------------------------------ */

const isServedMime = (mime: string): mime is HrDocumentMime => (hrDocumentMimes as readonly string[]).includes(mime);

/**
 * The views of `versions`, keyed by lower-cased version id, reading their files and their publishers in ONE
 * query each (no N+1). A POLICY version carries its file's metadata (null if the row is gone or holds a MIME
 * we never serve); a PRIVACY_NOTICE version carries its text. Exported for Task 5's "mine" list.
 */
export async function hrPolicyVersionViews(db: Prisma.TransactionClient, versions: readonly HrPolicyVersionRow[]): Promise<Map<string, HrPolicyVersionView>> {
  const out = new Map<string, HrPolicyVersionView>();
  if (versions.length === 0) return out;
  const docIds = [...new Set(versions.map((v) => v.documentId).filter((id): id is string => id !== null))];
  const [files, users] = await Promise.all([
    docIds.length === 0 ? Promise.resolve([]) : db.hrDocument.findMany({ where: { id: { in: docIds } }, select: FILE_SELECT }),
    // Deactivated publishers included on purpose: a version must still say who published it.
    db.user.findMany({ where: { id: { in: [...new Set(versions.map((v) => v.publishedById))] } }, select: { id: true, name: true, avatarUrl: true } })
  ]);
  const fileById = new Map(files.map((f) => [f.id.toLowerCase(), f]));
  const names = new Map<string, HrPersonRef>(users.map((u) => [u.id.toLowerCase(), { id: u.id, name: u.name, avatarUrl: u.avatarUrl }]));
  for (const v of versions) {
    const file = v.documentId === null ? undefined : fileById.get(v.documentId.toLowerCase());
    out.set(v.id.toLowerCase(), {
      id: v.id,
      number: v.number,
      publishedAt: v.publishedAt.toISOString(),
      publishedBy: names.get(v.publishedById.toLowerCase()) ?? null,
      changeNote: v.changeNote,
      file: file && isServedMime(file.mime) ? { fileName: file.fileName, mime: file.mime, sizeBytes: file.sizeBytes } : null,
      body: v.body
    });
  }
  return out;
}

const scopeOf = (p: PolicyRow) => ({
  employmentTypes: scopeList(p.scopeEmploymentTypes) as EmploymentTypeKey[],
  siteIds: scopeList(p.scopeSiteIds)
});

/** D8: hr:config AND documents on AND a POLICY row; publish also needs it not archived (409 otherwise). */
function canOf(actor: HrActor, p: PolicyRow, moduleOn: boolean): HrPolicyAdminView["can"] {
  const config = holds(actor, permissions.HR_CONFIG) && moduleOn && p.kind === "POLICY";
  return { edit: config, publish: config && p.archivedAt === null, archive: config };
}

/** Is `p` asking anyone right now: a version exists and it is not archived (D5). */
const asking = (p: PolicyRow) => p.currentVersionId !== null && p.archivedAt === null;

/**
 * The admin views of `policies` in their order, with counts from ONE audience load and ONE acknowledgement
 * query over the current versions (no N+1), plus one version read and the version views' own queries.
 * Counts (D6): inScope = active people it applies to; acknowledged = those of them who accepted the CURRENT
 * version; pending = the rest while it is asking, else 0.
 */
async function adminViews(actor: HrActor, policies: readonly PolicyRow[], moduleOn: boolean): Promise<HrPolicyAdminView[]> {
  if (policies.length === 0) return [];
  const currentIds = policies.map((p) => p.currentVersionId).filter((id): id is string => id !== null);
  const [audience, acks, currents] = await Promise.all([
    loadAudience(prisma),
    currentIds.length === 0 ? Promise.resolve([]) : prisma.hrPolicyAcknowledgement.findMany({ where: { versionId: { in: currentIds } }, select: { versionId: true, userId: true } }),
    currentIds.length === 0 ? Promise.resolve([]) : prisma.hrCompanyPolicyVersion.findMany({ where: { id: { in: currentIds } }, select: VERSION_SELECT })
  ]);
  const accepted = new Set(acks.map((a) => `${a.versionId.toLowerCase()}|${a.userId.toLowerCase()}`));
  const versionViews = await hrPolicyVersionViews(prisma, currents);
  return policies.map((p) => {
    const counts: HrPolicyCounts = { inScope: 0, acknowledged: 0, pending: 0 };
    const current = p.currentVersionId?.toLowerCase() ?? null;
    // The scope lists are read once per policy, not once per person.
    const appliesTo = policyAudienceTest(p);
    for (const person of audience) {
      if (!appliesTo(person)) continue;
      counts.inScope += 1;
      if (current !== null && accepted.has(`${current}|${person.id.toLowerCase()}`)) counts.acknowledged += 1;
      else if (asking(p)) counts.pending += 1;
    }
    return {
      id: p.id,
      kind: p.kind as SharedHrPolicyKind,
      title: p.title,
      description: p.description,
      scope: scopeOf(p),
      archived: p.archivedAt !== null,
      currentVersion: current === null ? null : (versionViews.get(current) ?? null),
      counts,
      can: canOf(actor, p, moduleOn)
    };
  });
}

async function documentsModuleOn(): Promise<boolean> {
  return (await getHrmsStatus()).enabled.documents;
}

/* ------------------------------------------------------------------ *
 * Reads (hr:view, no module gate: D8)
 * ------------------------------------------------------------------ */

// validate() discards its parse, so a query string arrives as text. hrStrictObject: fixed messages only.
const listQuery = hrStrictObject({ includeArchived: z.enum(["true", "false"], "Choose whether to include archived policies.").optional() });

/** hr:view or hr:config. kind POLICY only (the notice has its own service); archived only with includeArchived "true". Counts by one
 *  audience load and ONE ack query over the current versions (no N+1). */
export async function listHrPolicies(actor: HrActor, query: unknown): Promise<HrPolicyAdminView[]> {
  if (!readsLibrary(actor)) throw readForbidden();
  const q = listQuery.parse(query ?? {});
  const where: Prisma.HrCompanyPolicyWhereInput = { kind: "POLICY" };
  if (q.includeArchived !== "true") where.archivedAt = null;
  const [rows, moduleOn] = await Promise.all([
    prisma.hrCompanyPolicy.findMany({ where, orderBy: [{ title: "asc" }, { id: "asc" }], take: LIST_MAX, select: POLICY_SELECT }),
    documentsModuleOn()
  ]);
  return adminViews(actor, rows, moduleOn);
}

/** One policy's detail view (any kind), versions newest first, at most 50. */
async function detailView(actor: HrActor, policy: PolicyRow, moduleOn: boolean): Promise<HrPolicyDetailView> {
  const [[admin], versions] = await Promise.all([
    adminViews(actor, [policy], moduleOn),
    prisma.hrCompanyPolicyVersion.findMany({ where: { policyId: policy.id }, orderBy: [{ number: "desc" }], take: VERSIONS_MAX, select: VERSION_SELECT })
  ]);
  const views = await hrPolicyVersionViews(prisma, versions);
  return { ...admin, versions: versions.map((v) => views.get(v.id.toLowerCase())).filter((v): v is HrPolicyVersionView => v !== undefined) };
}

/** hr:view or hr:config; any kind (the notice's detail page reuses it); versions newest first, at most 50. Unknown -> 404
 *  HR_POLICY_NOT_FOUND "Policy not found." */
export async function getHrPolicy(actor: HrActor, policyId: string): Promise<HrPolicyDetailView> {
  if (!readsLibrary(actor)) throw readForbidden();
  if (!validId(policyId)) throw policyNotFound();
  const [policy, moduleOn] = await Promise.all([prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT }), documentsModuleOn()]);
  if (!policy) throw policyNotFound();
  return detailView(actor, policy, moduleOn);
}

const PEOPLE_TAKE_MESSAGE = `Enter a page size of 1 to ${PEOPLE_TAKE_MAX}.`;
const CURSOR_MESSAGE = "This list has changed. Reload it.";
const peopleQuery = hrStrictObject({
  status: z.enum(["pending", "acknowledged"], "Choose who to list."),
  cursor: z.string(CURSOR_MESSAGE).min(1, CURSOR_MESSAGE).max(ID_MAX, CURSOR_MESSAGE).optional(),
  take: z
    .union([z.number(PEOPLE_TAKE_MESSAGE), z.string(PEOPLE_TAKE_MESSAGE).regex(/^\d{1,3}$/, PEOPLE_TAKE_MESSAGE).transform(Number)], PEOPLE_TAKE_MESSAGE)
    .pipe(z.number(PEOPLE_TAKE_MESSAGE).int(PEOPLE_TAKE_MESSAGE).min(1, PEOPLE_TAKE_MESSAGE).max(PEOPLE_TAKE_MAX, PEOPLE_TAKE_MESSAGE))
    .optional()
});

type AckRow = { versionId: string; number: number; acknowledgedAt: Date };

/** A policy's acceptances, by lower-cased person id, each with its version's number (one read of each table). */
async function acceptancesByPerson(policyId: string): Promise<Map<string, AckRow[]>> {
  const [acks, versions] = await Promise.all([
    prisma.hrPolicyAcknowledgement.findMany({ where: { policyId }, select: { versionId: true, userId: true, acknowledgedAt: true } }),
    prisma.hrCompanyPolicyVersion.findMany({ where: { policyId }, select: { id: true, number: true } })
  ]);
  const numberOf = new Map(versions.map((v) => [v.id.toLowerCase(), v.number]));
  const byPerson = new Map<string, AckRow[]>();
  for (const a of acks) {
    const number = numberOf.get(a.versionId.toLowerCase());
    if (number === undefined) continue;
    const key = a.userId.toLowerCase();
    byPerson.set(key, [...(byPerson.get(key) ?? []), { versionId: a.versionId, number, acknowledgedAt: a.acknowledgedAt }]);
  }
  return byPerson;
}

/** By name, then id (a total order, so a cursor names one place). */
function byNameThenId(a: HrPolicyPersonRow, b: HrPolicyPersonRow): number {
  const byName = a.person.name.localeCompare(b.person.name);
  if (byName !== 0) return byName;
  if (a.person.id === b.person.id) return 0;
  return a.person.id < b.person.id ? -1 : 1;
}

/** Every active, in-scope person in the `status` list, sorted by name, id (D6). Nobody is pending on a policy that asks nobody
 *  (no version yet, or archived: D5). */
async function policyPeopleRows(policy: PolicyRow, status: "pending" | "acknowledged"): Promise<HrPolicyPersonRow[]> {
  const [people, acksBy] = await Promise.all([
    prisma.user.findMany({
      where: ACTIVE_AUDIENCE_WHERE,
      select: { id: true, name: true, avatarUrl: true, employmentType: true, siteId: true },
      orderBy: { id: "asc" },
      take: AUDIENCE_MAX
    }),
    acceptancesByPerson(policy.id)
  ]);
  const rows: HrPolicyPersonRow[] = [];
  const appliesTo = policyAudienceTest(policy);
  for (const p of people) {
    const person: AudiencePerson = { id: p.id, employmentType: p.employmentType ?? null, siteId: p.siteId ?? null };
    if (!appliesTo(person)) continue;
    const ack = ackStatusFor(policy.currentVersionId, acksBy.get(p.id.toLowerCase()) ?? []);
    const listed = status === "acknowledged" ? ack.status === "ACKNOWLEDGED" : ack.status === "PENDING" && asking(policy);
    if (listed) rows.push({ person: { id: p.id, name: p.name, avatarUrl: p.avatarUrl }, ...ack });
  }
  return rows.sort(byNameThenId);
}

/** hr:view; status "pending" | "acknowledged" (required); active in-scope people only (D6); sorted by name, id; cursor = the last
 *  person id served; take 1-50 (default 25); a cursor naming nobody in the list -> 422 HR_CURSOR_INVALID. */
export async function listHrPolicyPeople(actor: HrActor, policyId: string, query: unknown): Promise<HrPolicyPeoplePage> {
  if (!holds(actor, permissions.HR_VIEW)) throw readForbidden();
  const q = peopleQuery.parse(query ?? {});
  if (!validId(policyId)) throw policyNotFound();
  const policy = await prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT });
  if (!policy) throw policyNotFound();
  const rows = await policyPeopleRows(policy, q.status);
  let start = 0;
  if (q.cursor !== undefined) {
    const at = rows.findIndex((r) => sameId(r.person.id, q.cursor));
    if (at < 0) throw cursorInvalid();
    start = at + 1;
  }
  const take = q.take ?? PEOPLE_TAKE_DEFAULT;
  const items = rows.slice(start, start + take);
  const nextCursor = start + take < rows.length && items.length > 0 ? items[items.length - 1].person.id : null;
  return { items, nextCursor };
}

/** hr:config: { sites: [{ id, name }] } from AttendanceSite, names only (D17). */
export async function hrPolicyScopeOptions(actor: HrActor): Promise<HrPolicyScopeOptions> {
  if (!holds(actor, permissions.HR_CONFIG)) throw writeForbidden();
  const sites = await prisma.attendanceSite.findMany({ select: { id: true, name: true }, orderBy: [{ name: "asc" }, { id: "asc" }] });
  return { sites };
}

/* ------------------------------------------------------------------ *
 * Writes (hr:config, documents on, the policy row locked FIRST: D15)
 * ------------------------------------------------------------------ */

/** The actor's canonical id (1b B1) for the rows and the audit; an actor the database does not know may not write. Exported for
 *  the privacy notice's publish. */
export async function canonicalActorId(actor: HrActor): Promise<string> {
  if (!validId(actor.id)) throw writeForbidden();
  const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
  if (!row) throw writeForbidden();
  return row.id;
}

/** hr:config, then the documents module, then the canonical actor id. Returns the module status (its quota is the publish's). */
async function writeGate(actor: HrActor) {
  if (!holds(actor, permissions.HR_CONFIG)) throw writeForbidden();
  const status = await assertHrmsModuleEnabled("documents");
  const actorId = await canonicalActorId(actor);
  return { status, actorId };
}

/** D6: every scope site must exist (the shared check), refused with a FIXED message that never quotes an id. */
async function assertPolicySites(siteIds: readonly string[]): Promise<void> {
  try {
    await assertKnownScopeSites(siteIds, prisma);
  } catch (error) {
    if (error instanceof AppError && error.code === "UNKNOWN_SITE") throw unknownSite();
    throw error;
  }
}

/** D15: the policy row FOR UPDATE, FIRST in its transaction, then a fresh read of it (READ COMMITTED). Exported for the privacy
 *  notice's publish. */
export async function lockPolicy(tx: Prisma.TransactionClient, policyId: string): Promise<PolicyRow | null> {
  await tx.$queryRaw`SELECT id FROM \`HrCompanyPolicy\` WHERE id = ${policyId} FOR UPDATE`;
  return tx.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT });
}

/** A POLICY row the HR side may change; the notice row is 422 HR_POLICY_KIND. */
function assertChangeable(policy: PolicyRow | null): asserts policy is PolicyRow {
  if (!policy) throw policyNotFound();
  if (policy.kind !== "POLICY") throw noticeRow();
}

const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

/** A write's transaction: contention is 409 HR_REQUEST_BUSY, a lost title race is 409 HR_POLICY_EXISTS. */
async function policyTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  try {
    return await prisma.$transaction(fn, HR_TX_OPTIONS);
  } catch (error) {
    if (isHrLockContention(error)) throw busy();
    if (isUniqueViolation(error)) throw titleTaken();
    throw error;
  }
}

/** A JSON scope list as stored: [] is NULL (everyone on that axis), like the leave scopes. */
const scopeColumn = (values: readonly string[]): Prisma.InputJsonValue | typeof Prisma.DbNull => (values.length === 0 ? Prisma.DbNull : [...values]);

/** hrPolicyInputSchema; sites checked; (kind, title) taken -> 409 HR_POLICY_EXISTS "A policy with this title already exists." (P2002 too).
 *  Audit hr.policy_created { policyId }. No version: nobody is asked yet (D5). */
export async function createHrPolicy(actor: HrActor, body: unknown): Promise<HrPolicyAdminView> {
  const { status, actorId } = await writeGate(actor);
  const input = hrPolicyInputSchema.parse(body);
  await assertPolicySites(input.scope.siteIds);
  if (await prisma.hrCompanyPolicy.findFirst({ where: { kind: "POLICY", title: input.title }, select: { id: true } })) throw titleTaken();
  const id = randomUUID();
  await policyTransaction(async (tx) => {
    await tx.hrCompanyPolicy.create({
      data: {
        id,
        kind: "POLICY",
        title: input.title,
        description: input.description,
        scopeEmploymentTypes: scopeColumn(input.scope.employmentTypes),
        scopeSiteIds: scopeColumn(input.scope.siteIds),
        createdById: actorId
      },
      select: { id: true }
    });
    await auditTx(tx, actorId, "hr.policy_created", HR_POLICY_ENTITY, id, { policyId: id }, ipOf(actor));
  });
  return freshAdminView(actor, id, status.enabled.documents);
}

/** A site list a site delete emptied (policy-scope-sites.service.ts): a stored [] (NOT null, which is "everyone"). Restoring such a
 *  policy would widen it to everyone, so a restore is refused until HR chooses a scope (an edit writes NULL or real sites). Only the
 *  site axis: no cleanup empties the employment-type axis. */
const siteScopeEmptied = (policy: PolicyRow) => Array.isArray(policy.scopeSiteIds) && policy.scopeSiteIds.length === 0;

/** The changed field NAMES of an edit (never their values). */
function changedFields(before: PolicyRow, input: { title: string; description: string | null; scope: { employmentTypes: string[]; siteIds: string[] } }): string[] {
  const fields: string[] = [];
  if (before.title !== input.title) fields.push("title");
  if ((before.description ?? null) !== input.description) fields.push("description");
  const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().join("\u0000") === [...b].sort().join("\u0000");
  const was = scopeOf(before);
  // A stored [] (a site delete emptied it) and an input [] read alike, but the edit is a change: it writes NULL ("everyone", chosen).
  const sitesChanged = !sameList(was.siteIds.map((s) => s.toLowerCase()), input.scope.siteIds) || (siteScopeEmptied(before) && input.scope.siteIds.length === 0);
  if (!sameList(was.employmentTypes, input.scope.employmentTypes) || sitesChanged) fields.push("scope");
  return fields;
}

/** Same schema; title, description and scope only; never a PRIVACY_NOTICE row (422 HR_POLICY_KIND "Edit the privacy notice from its own card.").
 *  Audit hr.policy_updated { policyId, fields } (names only). */
export async function updateHrPolicy(actor: HrActor, policyId: string, body: unknown): Promise<HrPolicyAdminView> {
  const { status, actorId } = await writeGate(actor);
  const input = hrPolicyInputSchema.parse(body);
  if (!validId(policyId)) throw policyNotFound();
  assertChangeable(await prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT }));
  await assertPolicySites(input.scope.siteIds);
  const id = await policyTransaction(async (tx) => {
    const policy = await lockPolicy(tx, policyId);
    assertChangeable(policy);
    const fields = changedFields(policy, input);
    if (fields.length === 0) return policy.id;
    if (fields.includes("title")) {
      const clash = await tx.hrCompanyPolicy.findFirst({ where: { kind: "POLICY", title: input.title, id: { not: policy.id } }, select: { id: true } });
      if (clash) throw titleTaken();
    }
    await tx.hrCompanyPolicy.update({
      where: { id: policy.id },
      data: {
        title: input.title,
        description: input.description,
        scopeEmploymentTypes: scopeColumn(input.scope.employmentTypes),
        scopeSiteIds: scopeColumn(input.scope.siteIds),
        updatedById: actorId
      },
      select: { id: true }
    });
    await auditTx(tx, actorId, "hr.policy_updated", HR_POLICY_ENTITY, policy.id, { policyId: policy.id, fields }, ipOf(actor));
    return policy.id;
  });
  return freshAdminView(actor, id, status.enabled.documents);
}

/** hrPolicyArchiveSchema; PRIVACY_NOTICE refused as above. Audit hr.policy_archived / hr.policy_restored { policyId }.
 *  Asking for the state it is already in changes and audits nothing. A restore of a policy whose site list a site delete emptied is
 *  409 HR_POLICY_SCOPE_REQUIRED (it would otherwise apply to everyone). */
export async function setHrPolicyArchived(actor: HrActor, policyId: string, body: unknown): Promise<HrPolicyAdminView> {
  const { status, actorId } = await writeGate(actor);
  const { archived } = hrPolicyArchiveSchema.parse(body);
  if (!validId(policyId)) throw policyNotFound();
  assertChangeable(await prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT }));
  const id = await policyTransaction(async (tx) => {
    const policy = await lockPolicy(tx, policyId);
    assertChangeable(policy);
    if ((policy.archivedAt !== null) === archived) return policy.id;
    if (!archived && siteScopeEmptied(policy)) throw scopeRequired();
    await tx.hrCompanyPolicy.update({ where: { id: policy.id }, data: { archivedAt: archived ? new Date() : null, updatedById: actorId }, select: { id: true } });
    await auditTx(tx, actorId, archived ? "hr.policy_archived" : "hr.policy_restored", HR_POLICY_ENTITY, policy.id, { policyId: policy.id }, ipOf(actor));
    return policy.id;
  });
  return freshAdminView(actor, id, status.enabled.documents);
}

/** What a publish's transaction wrote, as it saw it under the policy lock (the post-commit fallback view is built from it). */
interface PublishedVersion {
  policy: PolicyRow;
  versionId: string;
  number: number;
  publishedAt: Date;
  changeNote: string | null;
  fileName: string;
  mime: HrDocumentMime;
  sizeBytes: number;
}

/** D1: the seeded COMPANY_POLICY type, found by HR_COMPANY_POLICY_TYPE_CODE only (never its name, which may be a fallback); a row of
 *  any other category under that code is no policy type (null, fail closed). */
async function companyPolicyType(): Promise<{ id: string } | null> {
  const type = await prisma.hrDocumentType.findFirst({ where: { code: HR_COMPANY_POLICY_TYPE_CODE }, select: { id: true, category: true } });
  return type?.category === "POLICY_ACK" ? { id: type.id } : null;
}

/** A POLICY row that may take a new version: not the notice (422), not archived (409). */
function assertPublishable(policy: PolicyRow | null): asserts policy is PolicyRow {
  assertChangeable(policy);
  if (policy.archivedAt !== null) throw archivedPolicy();
}

/** The next version of a POLICY (archived -> 409 HR_POLICY_ARCHIVED "Restore this policy before publishing a new version."). See the
 *  header (D1, D15, 3a D15) for the pipeline, the locks and the file's removal on failure. */
export async function publishHrPolicyVersion(actor: HrActor, policyId: string, upload: HrDocumentUpload): Promise<HrPolicyDetailView> {
  // 1. The text fields (strict, fixed messages).
  const fields = hrPolicyVersionFieldsSchema.parse(upload.fields ?? {});
  // 2. hr:config, documents on (the status carries the quota, reused under the lock), the canonical actor.
  const { status, actorId } = await writeGate(actor);
  // 3. The policy, early (checked again under its lock): nothing is written for an unknown, notice or archived row.
  if (!validId(policyId)) throw policyNotFound();
  assertPublishable(await prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT }));
  // 4. The file (D2): sniff + extension agreement, the scanner (fixed label), the image re-encode.
  const { mime } = checkHrUpload(upload.buffer, upload.originalName);
  await assertUploadIsClean(upload.buffer, SCAN_LABEL);
  const bytes = await normaliseHrUpload(upload.buffer, mime);
  // 5. D1: the seeded type, by its code only.
  const type = await companyPolicyType();
  if (!type) throw typeMissing();
  // 6. 3b D12 + gap fix D1: the workspace quota, RESERVED before any write (a policy file is nobody's self-upload). The id
  // first: the reservation and the file's AAD both need it. Every failure from here releases the reservation.
  const documentId = randomUUID();
  await reserveHrStorage({ documentId, quotaMb: status.documentStorageMb, bytes: bytes.length, selfUploaderId: null });
  // 6b. Storage phase B: the workspace's total limit too (a refusal gives the HR reservation back).
  const workspaceHold: StorageHold = await holdWorkspaceStorageForHr(documentId, bytes.length);
  // 7. 3a D15: the file.
  let sealed: SealedHrFile;
  try {
    sealed = await writeHrDocumentFile(documentId, bytes);
  } catch (error) {
    await releaseHrStorageReservation(documentId);
    await workspaceHold.release();
    throw error;
  }
  let published: PublishedVersion;
  try {
    published = await prisma.$transaction(async (tx): Promise<PublishedVersion> => {
      // D15: the policy row FIRST; nothing here locks a User or an HrDocumentType row before it.
      const policy = await lockPolicy(tx, policyId);
      assertPublishable(policy);
      // 3b D12 again, on usage as it is now (a plain read, no lock). A refusal throws, so the catch removes the file.
      await assertHrStorageRoom(tx, status.documentStorageMb, sealed.sizeBytes, null);
      // Gap fix D1: the reservation goes in the same commit as the row (gone or dead: 409 HR_REQUEST_BUSY, rolled back).
      await consumeHrStorageReservation(tx, documentId);
      const fileName = hrDocumentFileName(policy.title, todayKeyFor(new Date(), null, serverTimezone), mime);
      await tx.hrDocument.create({
        data: {
          id: documentId,
          userId: null,
          preJoinerId: null,
          typeId: type.id,
          fileName,
          mime,
          sizeBytes: sealed.sizeBytes,
          sha256: sealed.sha256,
          storageKey: sealed.storageKey,
          dataKeyEnc: sealed.dataKeyEnc,
          status: "NOT_REQUIRED",
          uploadedById: actorId
        },
        select: { id: true }
      });
      // Read after the lock at READ COMMITTED: a publish that committed while this one waited is seen.
      const last = await tx.hrCompanyPolicyVersion.findFirst({ where: { policyId: policy.id }, orderBy: [{ number: "desc" }], select: { number: true } });
      const number = (last?.number ?? 0) + 1;
      const changeNote = fields.changeNote ?? null;
      const version = await tx.hrCompanyPolicyVersion.create({
        data: { policyId: policy.id, number, documentId, changeNote, publishedById: actorId },
        select: { id: true, publishedAt: true }
      });
      await tx.hrCompanyPolicy.update({ where: { id: policy.id }, data: { currentVersionId: version.id, updatedById: actorId }, select: { id: true } });
      await auditTx(tx, actorId, "hr.policy_version_published", HR_POLICY_ENTITY, policy.id, { policyId: policy.id, versionId: version.id, number }, ipOf(actor));
      return { policy, versionId: version.id, number, publishedAt: version.publishedAt, changeNote, fileName, mime, sizeBytes: sealed.sizeBytes };
    }, HR_TX_OPTIONS);
  } catch (error) {
    // 3a D15: the file goes too (best effort; the log carries the id and a code only).
    await removeHrDocumentFile(sealed.storageKey, documentId).catch((removeError: unknown) => {
      console.error(`[hr-policies] could not remove the file of failed publish ${documentId}: ${errorCodeOf(removeError)}`);
    });
    // Gap fix D1: the rolled-back transaction put the reservation back; give it up (never throws).
    await releaseHrStorageReservation(documentId);
    await workspaceHold.release();
    // A lost race on (policyId, number) or documentId means the policy lock was not the one that serialised it: try again.
    if (isHrLockContention(error) || isUniqueViolation(error)) throw busy();
    throw error;
  }
  // Storage phase B: the meter moves to the sealed size (never throws).
  await workspaceHold.settle(sealed.sizeBytes);
  // D16, after the commit: everyone it applies to is told in-app. Never awaited, never fails the request.
  runInBackground(noticeHrPolicyPublished(published.policy.id), "hr-policy-notice");
  return committedDetail(actor, published, status.enabled.documents);
}

/**
 * The publisher's view of a version that has just COMMITTED. Normally the detail view any read serves. If that re-read
 * fails (or the policy is gone), the answer is a minimal view from what this publish wrote, never a 404 or a 500 (3a's
 * rule: nothing after the commit fails the request): no counts, no actions, no names, only this version. The log carries
 * the policy id and a code only. The next read serves the full view.
 */
async function committedDetail(actor: HrActor, published: PublishedVersion, moduleOn: boolean): Promise<HrPolicyDetailView> {
  let reason: string;
  try {
    const policy = await prisma.hrCompanyPolicy.findUnique({ where: { id: published.policy.id }, select: POLICY_SELECT });
    if (policy) return await detailView(actor, policy, moduleOn);
    reason = "GONE_AFTER_COMMIT";
  } catch (error) {
    reason = errorCodeOf(error);
  }
  console.error(`[hr-policies] publish on ${published.policy.id} is stored; its view fell back to the minimal one: ${reason}`);
  const p = published.policy;
  const version: HrPolicyVersionView = {
    id: published.versionId,
    number: published.number,
    publishedAt: published.publishedAt.toISOString(),
    publishedBy: null,
    changeNote: published.changeNote,
    file: { fileName: published.fileName, mime: published.mime, sizeBytes: published.sizeBytes },
    body: null
  };
  return {
    id: p.id,
    kind: p.kind as SharedHrPolicyKind,
    title: p.title,
    description: p.description,
    scope: scopeOf(p),
    archived: false,
    currentVersion: version,
    counts: { inScope: 0, acknowledged: 0, pending: 0 },
    can: { edit: false, publish: false, archive: false },
    versions: [version]
  };
}

/** The admin view of a policy just written (a fresh read, outside the transaction). */
async function freshAdminView(actor: HrActor, policyId: string, moduleOn: boolean): Promise<HrPolicyAdminView> {
  const policy = await prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT });
  if (!policy) throw policyNotFound();
  const [view] = await adminViews(actor, [policy], moduleOn);
  return view;
}

/* ------------------------------------------------------------------ *
 * Download
 * ------------------------------------------------------------------ */

/** The download's viewer: hr:view, or hr:config (who manages the library), reads any version; anyone else must be an active human the policy applies to. Returns the canonical
 *  id for the audit row, or null when the actor may not see this version (the caller answers the one 404). */
async function downloadViewerId(actor: HrActor, policy: PolicyRow, versionId: string): Promise<string | null> {
  if (!validId(actor.id)) return null;
  if (readsLibrary(actor)) {
    const row = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
    return row?.id ?? null;
  }
  if (policy.kind !== "POLICY" || policy.archivedAt !== null || !sameId(policy.currentVersionId, versionId)) return null;
  const me = await prisma.user.findFirst({ where: { id: actor.id, ...ACTIVE_AUDIENCE_WHERE }, select: { id: true, employmentType: true, siteId: true } });
  if (!me || !policyAppliesTo(policy, { id: me.id, employmentType: me.employmentType ?? null, siteId: me.siteId ?? null })) return null;
  return me.id;
}

/** Gap fix D3: HrPolicyVersionOpen for (viewer, version), once; the first open's time stays. A lost insert race (P2002) means the row
 *  exists: a success. */
async function recordPolicyOpened(tx: Prisma.TransactionClient, userId: string, policyId: string, versionId: string): Promise<void> {
  const seen = await tx.hrPolicyVersionOpen.findFirst({ where: { versionId, userId }, select: { id: true } });
  if (seen) return;
  try {
    await tx.hrPolicyVersionOpen.create({ data: { policyId, versionId, userId }, select: { id: true } });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
}

/** hr:view or hr:config: any version of any policy (archived included). Otherwise: the policy is not archived, applies to the actor, and the version is
 *  CURRENT; anything else is 404 HR_POLICY_NOT_FOUND (one answer). A PRIVACY_NOTICE version has no file: 404. readHrDocumentFile with
 *  the version's document row; audit hr.policy_viewed { policyId, versionId } BEFORE returning (3a D13); no module gate. */
export async function downloadHrPolicyVersion(actor: HrActor, policyId: string, versionId: string): Promise<HrDocumentDownload> {
  if (!validId(policyId) || !validId(versionId)) throw policyNotFound();
  const policy = await prisma.hrCompanyPolicy.findUnique({ where: { id: policyId }, select: POLICY_SELECT });
  if (!policy) throw policyNotFound();
  const version = await prisma.hrCompanyPolicyVersion.findFirst({ where: { id: versionId, policyId: policy.id }, select: VERSION_SELECT });
  if (!version) throw policyNotFound();
  const viewerId = await downloadViewerId(actor, policy, version.id);
  if (viewerId === null || version.documentId === null) throw policyNotFound();
  const row = await prisma.hrDocument.findUnique({
    where: { id: version.documentId },
    // The three omitted columns, asked for by name: only the store reads them.
    select: { id: true, userId: true, preJoinerId: true, typeId: true, fileName: true, mime: true, deletedAt: true, purgedAt: true, storageKey: true, dataKeyEnc: true, sha256: true }
  });
  // D1, fail closed: only an owner-less file of the COMPANY_POLICY type is a policy file. A person's document is never served here.
  if (!row || row.userId !== null || row.preJoinerId !== null || row.deletedAt !== null || row.purgedAt !== null) throw policyNotFound();
  const type = await companyPolicyType();
  if (!type || !sameId(row.typeId, type.id)) throw policyNotFound();
  if (!row.storageKey || !row.dataKeyEnc || !row.sha256) throw policyNotFound();
  if (!isServedMime(row.mime)) throw storedRecordInvalid();

  // The row's own id (never the URL's spelling) builds the AAD and the path.
  const bytes = await readHrDocumentFile({ id: row.id, storageKey: row.storageKey, dataKeyEnc: row.dataKeyEnc, sha256: row.sha256 });
  try {
    // 3a D13: a view that cannot be recorded does not happen. Gap fix D3: the same commit records that this version's file was
    // served to this person (what accepting it needs), so neither is written without the other and both only once the bytes exist.
    await prisma.$transaction(async (tx) => {
      await auditTx(tx, viewerId, "hr.policy_viewed", HR_POLICY_ENTITY, policy.id, { policyId: policy.id, versionId: version.id }, ipOf(actor));
      await recordPolicyOpened(tx, viewerId, policy.id, version.id);
    }, HR_TX_OPTIONS);
  } catch (error) {
    bytes.fill(0);
    if (isHrLockContention(error)) throw busy();
    throw error;
  }
  return { bytes, mime: row.mime, fileName: row.fileName };
}
