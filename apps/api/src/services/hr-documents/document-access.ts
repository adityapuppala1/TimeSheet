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
 *   delete        !deleted, via hr, open, hr:manage, and the viewer is not the subject (round 3: the
 *                 owner never deletes; an HR holder's own documents are deleted by another HR holder).
 *                 No module gate (D11: a soft delete reduces exposure).
 *   requestPurge  via hr, open, hr:manage, no purge already pending, module on, not the subject.
 * "open" already carries SENS for a restricted type, so D7's "an action on a restricted type also needs
 * hr:documents:sensitive" holds without a second check.
 *
 * ROUND 3 (versions, delete). Every version is its own row; `current` says whether it is the one lists show.
 *   - delete is HR only now: via hr, open, hr:manage, not the subject, current. The owner can no longer delete
 *     (they upload a new version instead).
 *   - download of a NON-current version: via hr with hr:manage only (the history is HR's); the owner only ever
 *     opens the current one. verify, reject, delete and requestPurge apply to the current version only.
 *   - newVersion: live, current, module on, and either via self (the owner; the type must let employees upload, the
 *     document must be REJECTED and no change of it may be waiting) or via hr with hr:manage and not the subject (the
 *     same rule as an HR upload).
 *   - requestReplace, requestRemoval (HR document changes, R4): via self only, live, current, module on, the type lets
 *     employees upload, NOT rejected, no change waiting. HR decides them through the maker-checker engine.
 *   - history and restoreVersion: via hr, open, hr:manage (restore also live, current, module on, not the subject).
 *   - undelete: via hr, open, hr:manage, deleted, current, not the subject.
 *
 * A PROPOSAL (HR document changes, R6): a row with proposedFor set, the new copy of a document while HR decides. It is in
 * no list, so this only judges an open by id: its owner via self (open while it is not shredded); via hr a viewer to whom
 * the document would be open AND who holds hr:approve or hr:manage. Everyone else, a viewer to whom it would be locked
 * included: hidden, the 404 of an unknown id. download is its only action.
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
  /** Round 3: this row is its document's current version. Absent = current (a row stored before versions). */
  current?: boolean;
  /** A proposed new copy waiting for a decision (proposedFor set). Absent = an ordinary document. */
  proposal?: boolean;
  /** A DOCUMENT_CHANGE request of the owner is waiting on this document. Absent = none. */
  changePending?: boolean;
  /** employeeCanUpload: the owner may upload, and ask for a change, through self. Absent = false. */
  type: { sensitive: boolean; category: HrDocumentCategory; employeeCanUpload?: boolean; /** Programme phase 5 D16: never shown to the person themselves (a background report). */ hiddenFromPerson?: boolean };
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
  const visibility = documentVisibility(viewer, doc, via);
  if (doc.proposal !== true || via === "self") return visibility;
  // R6: via hr a proposal is for those who decide or manage documents, and is never listed as locked.
  const mayOpen = visibility === "open" && (holds(viewer, permissions.HR_APPROVE) || holds(viewer, permissions.HR_MANAGE));
  return mayOpen ? "open" : "hidden";
}

function documentVisibility(viewer: HrDocAccessViewer, doc: HrDocAccessDoc, via: HrDocumentVia): HrDocVisibility {
  if (doc.purged) return "hidden";
  if (doc.type.hiddenFromPerson === true && (via === "self" || isHrDocumentSubject(viewer.id, doc))) return "hidden";
  if (via === "self") return isHrDocumentSubject(viewer.id, doc) && !doc.deleted ? "open" : "hidden";
  if (!holds(viewer, permissions.HR_VIEW)) return "hidden";
  if (holds(viewer, permissions.HR_DOCUMENTS_SENSITIVE)) return "open";
  if (isHealthHrDocumentType(doc.type)) return "hidden";
  if (isRestrictedHrDocumentType(doc.type)) return "locked";
  return "open";
}

/** No action at all: a proposal's flags but download, and the service's fallback view. */
export const NO_HR_DOCUMENT_ACTIONS: Readonly<HrDocumentView["can"]> = Object.freeze({
  download: false,
  verify: false,
  reject: false,
  delete: false,
  requestPurge: false,
  newVersion: false,
  requestReplace: false,
  requestRemoval: false,
  history: false,
  restoreVersion: false,
  undelete: false
});

/** The can.* flags (D7, D9, D10, D11). moduleOn = documents enabled. download: open && !deleted.
 *  verify/reject: via hr, open, hr:manage, PENDING, !deleted, moduleOn, viewer not uploader and not subject.
 *  delete (round 3): via hr && open && hr:manage && current && !deleted && viewer not the subject (never the owner).
 *  requestPurge: via hr, open, hr:manage, !purgePending, moduleOn, viewer not the subject, and a user owner (4b D12: a
 *  DOCUMENT_PURGE needs a user subject, so a pre-joiner's document is never purge-requested). */
export function hrDocumentCan(viewer: HrDocAccessViewer, doc: HrDocAccessDoc, via: HrDocumentVia, moduleOn: boolean): HrDocumentView["can"] {
  const open = hrDocumentVisibility(viewer, doc, via) === "open";
  const live = open && !doc.deleted;
  if (doc.proposal === true) return { ...NO_HR_DOCUMENT_ACTIONS, download: live };
  const current = doc.current !== false;
  const isSubject = isHrDocumentSubject(viewer.id, doc);
  const isUploader = sameUserId(viewer.id, doc.uploadedById);
  const hrManage = via === "hr" && open && holds(viewer, permissions.HR_MANAGE);
  const decide = hrManage && live && current && doc.status === "PENDING" && moduleOn && !isUploader && !isSubject;
  // via self, "open" already means the viewer is the owner and the document is not deleted.
  const ownerActs = via === "self" && live && current && moduleOn && doc.type.employeeCanUpload === true && doc.changePending !== true;
  const rejected = doc.status === "REJECTED";
  const hrVersion = hrManage && live && current && moduleOn && !isSubject;
  return {
    // The owner opens the current version only; an older one is HR's (hr:manage), through the history.
    download: live && (current || hrManage),
    verify: decide,
    reject: decide,
    // Round 3: HR only (never the owner), and the current version only (a delete removes the document).
    delete: hrManage && current && !doc.deleted && !isSubject,
    requestPurge: hrManage && current && !doc.purgePending && moduleOn && !isSubject && doc.userId !== null,
    newVersion: (ownerActs && rejected) || hrVersion,
    requestReplace: ownerActs && !rejected,
    requestRemoval: ownerActs && !rejected,
    history: hrManage,
    restoreVersion: hrVersion,
    undelete: hrManage && current && doc.deleted && !isSubject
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
