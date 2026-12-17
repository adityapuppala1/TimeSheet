/**
 * WHAT: who may see and act on an HR document (spec 3.5, S5, S8, section 7; plan 3a D7, D9, D10, D11).
 * The ONE place the rules live: the document service (lists, the queue, download, upload, verify,
 * reject, delete, the purge request) asks here and never re-derives them. Pure: no database, no
 * tenant context, no clock. healthHrDocumentTypeIds is the only function that reads, through the
 * client the caller hands it.
 *
 * Gates check permission KEYS, never role names (S8): ADMIN, managers and team leads hold no hr:*
 * key, so through the "hr" route family they get nothing, and through "self" only their own. Owner
 * checks compare ids with sameUserId (1b B1); callers pass the canonical ids the database returned.
 *
 *   "restricted" = type.sensitive || category MEDICAL     "health" = category MEDICAL
 *   SENS = hr:documents:sensitive
 *
 * | via  | viewer                                | purged | health doc | restricted doc | other doc |
 * |------|---------------------------------------|--------|------------|----------------|-----------|
 * | self | the owner (not deleted)               | hidden | open       | open           | open      |
 * | self | the owner, deleted document           | hidden | hidden     | hidden         | hidden    |
 * | self | anyone else (HR included)             | hidden | hidden     | hidden         | hidden    |
 * | hr   | no hr:view (ADMIN, manager, employee) | hidden | hidden     | hidden         | hidden    |
 * | hr   | hr:view without SENS                  | hidden | HIDDEN (1) | LOCKED (2)     | open      |
 * | hr   | hr:view + SENS                        | hidden | open       | open           | open      |
 *
 * (1) hidden: absent from every list, the queue and every count (hrDocumentListWhere drops it in the
 *     query), and its download is the same 404 as an unknown id. The owner via "hr" has no shortcut:
 *     an HR holder without SENS does not see their own medical document through /people.
 * (2) locked: listed (type, status, dates) but never downloadable (403 HR_DOCUMENT_RESTRICTED), and
 *     no action applies to it.
 * Deleted documents stay "open" via hr so HR can request a purge (D10); the caller decides whether a
 * list shows deleted ones, and no deleted document is ever downloadable.
 *
 * The can.* flags (hrDocumentCan), each on top of the visibility above:
 *   download      open && !deleted. No module gate (D11: data stays readable after a downgrade).
 *   verify/reject via hr, open, hr:manage, PENDING, !deleted, module on, and the viewer is neither the
 *                 uploader nor the subject (S5, D9: one rule for "HR uploaded it" and "it is mine").
 *   delete        !deleted, and either via self, the owner uploaded it and it is not VERIFIED, or via
 *                 hr, open, hr:manage, and the viewer is not the subject (an HR holder's own documents
 *                 are theirs to delete only through self, under the owner's rules, as requestPurge).
 *                 No module gate (D11: a soft delete reduces exposure).
 *   requestPurge  via hr, open, hr:manage, no purge already pending, module on, not the subject.
 * "open" already carries SENS for a restricted type, so D7's "an action on a restricted type also needs
 * hr:documents:sensitive" holds without a second check.
 *
 * A PRE-JOINER DOCUMENT (plan 4b D12): a row with no user owner (userId null, preJoinerId set). The person has no
 * account, so it has no "self": via self it is hidden for EVERY viewer, and nobody is its subject (isHrDocumentSubject
 * is false, never sameUserId(x, null)). Via hr it follows the table above unchanged (MEDICAL hidden without SENS,
 * restricted locked, open otherwise), and verify/reject keep S5 (the uploader may not decide). requestPurge is false:
 * a DOCUMENT_PURGE needs a user subject; phase 6's retention purge removes such files. The pre-joiner's status rules
 * (upload, verify and reject only while OFFERED or ACCEPTED) are the document service's, not this module's.
 */
import type { Prisma } from "@prisma/client";
import { isHealthHrDocumentType, isRestrictedHrDocumentType, permissions, type HrDocumentCategory, type HrDocumentStatus, type HrDocumentView } from "@timesheet/shared";
import { sameUserId } from "../hr-change/eligibility.js";

/** Which route family asks: "self" is /profile/me (the owner's rights), "hr" is /people (hr:* keys only). */
export type HrDocumentVia = "self" | "hr";
export type HrDocVisibility = "hidden" | "locked" | "open";

export interface HrDocAccessViewer {
  id: string;
  permissions: readonly string[];
}

export interface HrDocAccessDoc {
  /** The subject (canonical), or null for a document with no user owner: a pre-joiner's (plan 4b D12), which only "hr" reaches. */
  userId: string | null;
  uploadedById: string;
  status: HrDocumentStatus;
  deleted: boolean;
  purged: boolean;
  /** A DOCUMENT_PURGE request for this document is waiting. */
  purgePending: boolean;
  type: { sensitive: boolean; category: HrDocumentCategory };
}

const holds = (viewer: HrDocAccessViewer, key: string) => viewer.permissions.includes(key);

/** 4b D12, the null-owner guard: whether `viewerId` is the document's user owner. A document with no user owner (a
 *  pre-joiner's) has no subject at all, so this is false for it: never sameUserId(x, null), and never "" === "". */
export function isHrDocumentSubject(viewerId: string, doc: Pick<HrDocAccessDoc, "userId">): boolean {
  const owner = doc.userId;
  return !!owner && !!viewerId && sameUserId(viewerId, owner);
}

/** D7. "self": the owner (sameUserId) sees own un-deleted, un-purged documents open; anyone else hidden, and a document
 *  with no user owner (4b D12, a pre-joiner's) is hidden via self for everyone.
 *  "hr": no owner shortcut. Without hr:view -> hidden. Purged -> hidden. Health without hr:documents:sensitive -> hidden.
 *  Restricted without hr:documents:sensitive -> locked. Else open (deleted ones too: the caller filters deleted). */
export function hrDocumentVisibility(viewer: HrDocAccessViewer, doc: HrDocAccessDoc, via: HrDocumentVia): HrDocVisibility {
  if (doc.purged) return "hidden";
  if (via === "self") return isHrDocumentSubject(viewer.id, doc) && !doc.deleted ? "open" : "hidden";
  if (!holds(viewer, permissions.HR_VIEW)) return "hidden";
  if (holds(viewer, permissions.HR_DOCUMENTS_SENSITIVE)) return "open";
  if (isHealthHrDocumentType(doc.type)) return "hidden";
  if (isRestrictedHrDocumentType(doc.type)) return "locked";
  return "open";
}

/** The can.* flags (D7, D9, D10, D11). moduleOn = documents enabled. download: open && !deleted.
 *  verify/reject: via hr, open, hr:manage, PENDING, !deleted, moduleOn, viewer not uploader and not subject.
 *  delete: !deleted && (via self && owner uploaded it && status !== VERIFIED || via hr && open && hr:manage && viewer not the subject).
 *  requestPurge: via hr, open, hr:manage, !purgePending, moduleOn, viewer not the subject, and a user owner (4b D12: a
 *  DOCUMENT_PURGE needs a user subject, so a pre-joiner's document is never purge-requested). */
export function hrDocumentCan(viewer: HrDocAccessViewer, doc: HrDocAccessDoc, via: HrDocumentVia, moduleOn: boolean): HrDocumentView["can"] {
  const open = hrDocumentVisibility(viewer, doc, via) === "open";
  const live = open && !doc.deleted;
  const isSubject = isHrDocumentSubject(viewer.id, doc);
  const isUploader = sameUserId(viewer.id, doc.uploadedById);
  const hrManage = via === "hr" && open && holds(viewer, permissions.HR_MANAGE);
  const decide = hrManage && live && doc.status === "PENDING" && moduleOn && !isUploader && !isSubject;
  // via self, "open" already means the viewer is the owner and the document is not deleted.
  const ownerDelete = via === "self" && live && isUploader && doc.status !== "VERIFIED";
  return {
    download: live,
    verify: decide,
    reject: decide,
    delete: ownerDelete || (hrManage && !doc.deleted && !isSubject),
    requestPurge: hrManage && !doc.purgePending && moduleOn && !isSubject && doc.userId !== null
  };
}

/** The where-fragment every hr-side list adds: drops MEDICAL-type documents for a viewer without hr:documents:sensitive (no row, no count).
 *  HrDocument has no Prisma relation to its type (no FK, 1b D6), so this is `{ typeId: { notIn: healthTypeIds } }` (or {} when the viewer
 *  holds the key or the list is empty). Pure.
 *  COMBINE IT ONLY THROUGH `AND: [hrDocumentListWhere(...), ...otherFilters]`, never by object spread: a spread caller filter that also
 *  names `typeId` (`{ ...listWhere, typeId: chosen }`) silently replaces the notIn, and a MEDICAL type id typed into a filter would then
 *  list hidden documents. */
export function hrDocumentListWhere(viewer: HrDocAccessViewer, healthTypeIds: readonly string[]): Prisma.HrDocumentWhereInput {
  if (holds(viewer, permissions.HR_DOCUMENTS_SENSITIVE) || healthTypeIds.length === 0) return {};
  return { typeId: { notIn: [...healthTypeIds] } };
}

/** The ids of MEDICAL types, archived ones included, read once per list call. */
export async function healthHrDocumentTypeIds(db: Prisma.TransactionClient): Promise<string[]> {
  const rows = await db.hrDocumentType.findMany({ where: { category: "MEDICAL" }, select: { id: true } });
  return rows.map((r) => r.id);
}
