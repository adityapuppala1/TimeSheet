# HR documents: one per type, changes by request, redesign

Decided 2026-12-26. Branch V31-ats-hrms, uncommitted work (another chat's work is in the same tree: never revert, stash, commit or push).

## Why
- A new upload of a type already on file was refused only for an identical file (`assertNotDuplicate`, sha256), so two PAN cards were accepted.
- The employee's "New version" replaced a verified document at once, with no approval.

## Rules (the server enforces every one; the web only mirrors them)
R1. `HrDocumentType.allowSeveral` (default false). When false, a person (user or pre-joiner) has at most one live document of the type
    (current, not deleted, not purged; REJECTED counts). A second new upload: 409 `HR_DOCUMENT_TYPE_ON_FILE`, checked early and again
    under the owner's lock (race-safe). Undelete refuses the same way. System filing (offers, letters, background report, joining portal) and
    conversion are not blocked. Turning the switch off while people hold several is allowed; nothing is deleted.
R2. When `allowSeveral` is true, an upload of a new document needs `label` (2 to 60 characters, trimmed; "Which one is it?", e.g. "B.Tech"), unique per
    person and type among live documents, case-insensitively (409 `HR_DOCUMENT_LABEL_TAKEN`). When false a label is refused (422). A new version keeps
    the label. Old and system-filed rows have none. No label is ever in an audit row, a notice, an email or an AI feature.
R3. Seeds: true for DEGREE_CERTIFICATE, RELIEVING_LETTER, EXPERIENCE_LETTER, ACCEPTED_OFFER, ISSUED_*, BACKGROUND_REPORT. Everything else, custom types included: false.
R4. Employee, own document (via self), type `employeeCanUpload`, module on, no open change request on it:
    - REJECTED: uploads a new copy directly (`newVersion`), as HR asked for one.
    - PENDING, VERIFIED, NOT_REQUIRED: `newVersion` is false. They ask HR: `requestReplace` (new file + reason) or `requestRemoval` (reason).
    - types with employeeCanUpload false: neither.
    HR (via hr, hr:manage, not the subject) keeps newVersion / delete / purge / restore as today.
R5. A request is a `DOCUMENT_CHANGE` in the existing maker-checker engine (services/hr-change). module "documents", sensitive false,
    viewPermission hr:documents:sensitive (as DOCUMENT_PURGE: a medical document's existence is hidden), subjectLink "/app/profile/hr",
    mayMake: the subject only. field = the document's id (so one open request per document). Fixed labels and masks only (no type or file name).
    payload: strict union { action: "REPLACE", documentId, proposedId } | { action: "REMOVE", documentId }.
R6. The proposed file is stored at once through the normal upload path (sniff, scan, re-encode, quota, self cap, encryption) as an HrDocument row with
    `proposedFor` = the current document's id, isCurrent false, versionGroupId null, status PENDING. It is in no list, queue, history, count of versions,
    expiry sweep, checklist. It counts in the quota. The owner and whoever may see and decide the request can open it (audited like any view).
R7. Approve REPLACE (engine's decision transaction): the old current row stops being current, the proposed row gets the group, the next version number, the label,
    isCurrent true, proposedFor null, VERIFIED (or NOT_REQUIRED), decidedById = checker. Approve REMOVE: the soft delete of deleteHrDocument (whole group).
    If the document was replaced, deleted or purged meanwhile, the engine's HR_BEFORE_CHANGED answers.
R8. Reject, cancel, expire: the proposed file is crypto-shredded (its key nulled, purgedAt set; the daily sweep unlinks) in the same transaction. New optional
    handler hook `onClosed(tx, { requestId, subjectUserId, field })`, run by the engine on every path that closes without approval. It works without HR keys.
    A proposal whose request could not be created is shredded at once; one left by a crash (proposedFor set, older than 1 hour, no open request) by the daily sweep.
R9. HrDocumentView: + `label`, + `changeRequest: { id, action, requestedAt, proposedDocumentId | null, canCancel } | null` (only to those who may see the request),
    + can.requestReplace, can.requestRemoval. HrDocumentTypeView and input: + allowSeveral.
R10. Routes: POST /hr/documents/:documentId/change-requests/replace (multipart: file, reason, expiresOn?, maskedCopyConfirmed?),
    POST /hr/documents/:documentId/change-requests/remove ({ reason }), GET /hr/approvals/:id/document -> { action, current, proposed } (HrDocumentView | null) for whoever
    may see the request. Cancel is the engine's existing route.

## UI
- Documents tab (My HR profile, person page, pre-joiner): summary line; documents grouped by category; each a card with file kind, name and label, status in plain words, dates,
  View first, then the actions the server allows; a rejected one shows the reason and "Upload a new copy"; an open request shows what was asked and "Cancel request".
  "Not uploaded yet": the types this person can still add, each with Upload (opens the dialog with the type chosen). Two of a one-per-person type: a notice, nothing deleted.
- Upload dialog: only types that can still be added; label field for allowSeveral; the replace request asks for a reason and says HR decides.
- Viewer: wide panel, file on the left, details, actions and history on the right; one column on a phone.
- HR queue: View opens the viewer, with Verify and Don't accept in it. Approvals card: DOCUMENT_CHANGE shows the current and the proposed file with View.
- Document types page: grouped, searchable, "One per person" / "Several".
