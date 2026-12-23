/**
 * HRMS phase 6: the subject inventory (plan 6, "One subject inventory"; D11, D12).
 *
 * One table that classifies EVERY HR column about a person: what the anonymiser does to it when the person's
 * retention period ends (D11, `erase`), which period governs it (`retention`), and which Download my data edition
 * carries it (D12, `exportSelf` / `exportHr`). The anonymiser (Task 5) and the export builder (Task 6) read it; neither
 * keeps its own column list. hr-subject-inventory.test.ts reads every Hr* model and EmployeeProfile from the generated
 * client's DMMF and fails while a column is unclassified, so a new HR column cannot be silently missed by either.
 *
 * THE FIELDS:
 *   - subject: how a row is tied to the person. "userId" (the row's userId; for User, the row's own id),
 *     "subjectUserId", "preJoinerId" (for HrPreJoiner, the row's own id; a candidate), "via_run" (a checklist task,
 *     through its run's subject) or "via_user_entity" (an audit row whose entity, entityId or metadata names the
 *     subject, D11).
 *   - erase (D11): "delete_row" (the row goes: EmployeeProfile), "null", "crypto_shred" (a sealed value made
 *     unreadable for good: HrDocument's data key as DOCUMENT_PURGE does it; HrChangeRequest.payloadEnc set to "",
 *     the column being NOT NULL), "replace_text" ("Erased" / "Former candidate"), "remove_audit_keys" (JSON_REMOVE of
 *     the free-text keys, HR_AUDIT_FREE_TEXT_KEYS, Task 5) or "keep" (ids, codes, days and statuses: attrition
 *     counts, and the stub row's shape).
 *   - retention: "record" (HrmsSettings.hrRecordRetentionYears after exit, D10), "document_type" (the document
 *     type's retentionYearsAfterExit) or "pre_joiner" (the candidate rule, D10).
 *   - exportSelf / exportHr (D12): the self edition never carries a probation review, the exit interview, a
 *     checklist note, an HR request reason or decision note; the HR edition carries everything the self edition
 *     does, and those. CIPHERTEXT IS NEVER EXPORTED AS SUCH (*Enc / *Idx are false/false): the views mask from the
 *     *Last4 copies, and the export builder writes the DECRYPTED resignation reason (both editions, D5: the subject
 *     sees their own) and the decrypted interview (HR edition only) as fields of the exit section.
 *
 * HR_INVENTORY_NON_SUBJECT_MODELS: the HR models that hold no person's data (configuration and the policy library).
 *
 * NOT HR MODELS, AND NEVER ANONYMISED (plan 7 D14): the payroll snapshots (PayrollMonthSnapshot) and the month lock rows
 * (PayrollMonthLock). They are wage records with their own legal retention: the anonymiser never touches them, and they
 * are not in this table. A snapshot holds names, work emails, employee codes and day counts (no bank or PAN). Download
 * my data carries a person's own rows from them (plan 7 D14, Task 5), read from the snapshots, not through this table.
 */

export type HrEraseAction = "delete_row" | "null" | "crypto_shred" | "replace_text" | "remove_audit_keys" | "keep";

export interface HrInventoryColumn {
  model: string;
  column: string;
  subject: "userId" | "subjectUserId" | "preJoinerId" | "via_run" | "via_user_entity";
  erase: HrEraseAction;
  retention: "record" | "document_type" | "pre_joiner";
  exportSelf: boolean;
  exportHr: boolean;
}

/** The HR models about no one: they have no inventory entry at all. */
export const HR_INVENTORY_NON_SUBJECT_MODELS: readonly string[] = Object.freeze([
  "HrChecklistTemplate",
  "HrChecklistTemplateTask",
  "HrCompanyPolicy",
  "HrCompanyPolicyVersion",
  "HrDocumentType",
  "HrmsSettings",
  // Gap fix D1: the storage meter's lock row, and the bytes an upload in flight holds (a reservation lives for seconds, an hour at
  // most after a crash, and names only the document id and the self-uploader's id until the daily sweep deletes it).
  "HrStorageMeter",
  "HrStorageReservation",
  // Gap fix A3 (Lane A): the shared rate-limit counters. A row is a bucket name, an org and a user id (or an IP), a hit count and
  // a reset time; it lives for one limiter window (an hour at most) and the daily worker sweeps the expired ones. No HR data.
  "HrRateLimitCounter"
]);

/** [erase, exportSelf, exportHr] per column. */
type Spec = readonly [HrEraseAction, boolean, boolean];

const KEEP_HIDDEN: Spec = ["keep", false, false];
const KEEP_BOTH: Spec = ["keep", true, true];
const KEEP_HR: Spec = ["keep", false, true];
const NULL_BOTH: Spec = ["null", true, true];
const NULL_HR: Spec = ["null", false, true];
const NULL_HIDDEN: Spec = ["null", false, false];

function model(
  name: string,
  subject: HrInventoryColumn["subject"],
  retention: HrInventoryColumn["retention"],
  columns: Record<string, Spec>
): HrInventoryColumn[] {
  return Object.entries(columns).map(([column, [erase, exportSelf, exportHr]]) => ({ model: name, column, subject, erase, retention, exportSelf, exportHr }));
}

/** EmployeeProfile: the row is deleted (D11), which clears every column at once. Masked values only in exports (D12). */
const PROFILE_DELETE_BOTH: Spec = ["delete_row", true, true];
const PROFILE_DELETE_HIDDEN: Spec = ["delete_row", false, false];

export const HR_SUBJECT_INVENTORY: readonly HrInventoryColumn[] = Object.freeze(
  [
    // C9: the HR personal fields kept on User. The rest of the User row stays (D11).
    ...model("User", "userId", "record", { dateOfBirth: NULL_BOTH, gender: NULL_BOTH }),

    ...model("EmployeeProfile", "userId", "record", {
      userId: PROFILE_DELETE_HIDDEN,
      personalEmail: PROFILE_DELETE_BOTH,
      currentAddress: PROFILE_DELETE_BOTH,
      permanentAddress: PROFILE_DELETE_BOTH,
      emergencyContacts: PROFILE_DELETE_BOTH,
      bloodGroup: PROFILE_DELETE_BOTH,
      maritalStatus: PROFILE_DELETE_BOTH,
      nationality: PROFILE_DELETE_BOTH,
      noticePeriodDays: PROFILE_DELETE_BOTH,
      legalName: PROFILE_DELETE_BOTH,
      panEnc: PROFILE_DELETE_HIDDEN,
      panLast4: PROFILE_DELETE_BOTH,
      aadhaarLast4: PROFILE_DELETE_BOTH,
      uanEnc: PROFILE_DELETE_HIDDEN,
      uanLast4: PROFILE_DELETE_BOTH,
      bankAccountEnc: PROFILE_DELETE_HIDDEN,
      bankAccountLast4: PROFILE_DELETE_BOTH,
      bankAccountIdx: PROFILE_DELETE_HIDDEN,
      bankIfsc: PROFILE_DELETE_BOTH,
      bankName: PROFILE_DELETE_BOTH,
      accountHolderName: PROFILE_DELETE_BOTH,
      previousWorkEmail: PROFILE_DELETE_BOTH,
      workEmailChangedAt: PROFILE_DELETE_BOTH,
      updatedById: PROFILE_DELETE_HIDDEN,
      createdAt: PROFILE_DELETE_HIDDEN,
      updatedAt: PROFILE_DELETE_BOTH
    }),

    // Requests about the subject (decided ones only, D11). The self edition lists the ones they may see (D5), never a reason.
    ...model("HrChangeRequest", "subjectUserId", "record", {
      id: KEEP_HIDDEN,
      kind: KEEP_BOTH,
      subjectUserId: KEEP_HIDDEN,
      field: KEEP_HIDDEN,
      fieldLabel: KEEP_BOTH,
      payloadEnc: ["crypto_shred", false, false],
      beforeEnc: NULL_HIDDEN,
      payloadHash: KEEP_HIDDEN,
      beforeMasked: NULL_BOTH,
      afterMasked: NULL_BOTH,
      reason: ["replace_text", false, true],
      makerId: KEEP_HR,
      checkerId: KEEP_HR,
      status: KEEP_BOTH,
      decisionNote: NULL_HR,
      viaFallback: KEEP_HIDDEN,
      flag: KEEP_HIDDEN,
      matchIdx: NULL_HIDDEN,
      pendingKey: KEEP_HIDDEN,
      createdAt: KEEP_BOTH,
      decidedAt: KEEP_BOTH,
      expiresAt: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN
    }),

    // Documents: each due by its type (D11). A pre-joiner's documents (preJoinerId) are purged by the candidate erase.
    ...model("HrDocument", "userId", "document_type", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      preJoinerId: KEEP_HIDDEN,
      typeId: KEEP_BOTH,
      fileName: ["replace_text", true, true],
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sha256: NULL_HIDDEN,
      storageKey: NULL_HIDDEN,
      dataKeyEnc: ["crypto_shred", false, false],
      status: KEEP_BOTH,
      rejectReason: NULL_BOTH,
      expiresOn: KEEP_BOTH,
      expiryRemindedDays: KEEP_HIDDEN,
      // Gap fix D2: a send-attempt counter, no data about the person.
      expiryReminderAttempts: KEEP_HIDDEN,
      uploadedById: KEEP_HIDDEN,
      decidedById: KEEP_HIDDEN,
      decidedAt: KEEP_BOTH,
      deletedAt: KEEP_HIDDEN,
      deletedById: KEEP_HIDDEN,
      purgedAt: KEEP_HIDDEN,
      purgedById: KEEP_HIDDEN,
      // Round 3: version bookkeeping and the upload's size before compression; no data about the person.
      versionGroupId: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      isCurrent: KEEP_HIDDEN,
      uploadedSizeBytes: KEEP_HIDDEN,
      createdAt: KEEP_BOTH,
      updatedAt: KEEP_HIDDEN
    }),

    // Acceptances stay as proof (D11), without the address they came from.
    ...model("HrPolicyAcknowledgement", "userId", "record", {
      id: KEEP_HIDDEN,
      policyId: KEEP_BOTH,
      versionId: KEEP_BOTH,
      userId: KEEP_HIDDEN,
      acknowledgedAt: KEEP_BOTH,
      ipAddress: NULL_BOTH
    }),

    // Gap fix D3: the policy file was served to the person (what accepting it needs). Evidence next to the acceptance: ids and a time
    // only, kept like the acceptance; HR-internal, as the hr.policy_viewed audit row it is written with.
    ...model("HrPolicyVersionOpen", "userId", "record", {
      id: KEEP_HIDDEN,
      policyId: KEEP_HIDDEN,
      versionId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      openedAt: KEEP_HIDDEN
    }),

    // The subject's checklist runs (closed by then: a blocker rule). The cancel reason is HR's (D12).
    ...model("HrChecklistRun", "subjectUserId", "record", {
      id: KEEP_HIDDEN,
      templateId: KEEP_HIDDEN,
      templateVersion: KEEP_HIDDEN,
      templateName: KEEP_BOTH,
      kind: KEEP_BOTH,
      subjectUserId: KEEP_HIDDEN,
      preJoinerId: KEEP_HIDDEN,
      // Plan 7 D12, D14: a payroll run's month (a month, not a person); a person's runs never carry one.
      payrollMonth: KEEP_HIDDEN,
      anchorDate: KEEP_BOTH,
      status: KEEP_BOTH,
      openKey: KEEP_HIDDEN,
      startedById: KEEP_HR,
      cancelledById: KEEP_HR,
      cancelReason: NULL_HR,
      completedAt: KEEP_BOTH,
      cancelledAt: KEEP_BOTH,
      createdAt: KEEP_BOTH,
      updatedAt: KEEP_HIDDEN
    }),

    // Their tasks, through the run. Notes are written by HR and assignees for HR (D12: not in the self edition).
    ...model("HrChecklistTask", "via_run", "record", {
      id: KEEP_HIDDEN,
      runId: KEEP_HIDDEN,
      title: KEEP_BOTH,
      description: KEEP_BOTH,
      ownerRole: KEEP_BOTH,
      assigneeId: KEEP_HR,
      assigneeSource: KEEP_HIDDEN,
      offsetDays: KEEP_HIDDEN,
      dueDate: KEEP_BOTH,
      required: KEEP_BOTH,
      requiresDocumentTypeId: KEEP_HIDDEN,
      sortOrder: KEEP_HIDDEN,
      status: KEEP_BOTH,
      note: NULL_HR,
      doneById: KEEP_HR,
      doneAt: KEEP_BOTH,
      lastRemindedOn: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),

    // The candidate record (4b): the candidate rule for a withdrawn one; for the JOINED one linked by userId, the
    // former employee's erase replaces the name and clears designation and department (D11).
    ...model("HrPreJoiner", "preJoinerId", "pre_joiner", {
      id: KEEP_HIDDEN,
      name: ["replace_text", true, true],
      personalEmail: NULL_BOTH,
      phone: NULL_BOTH,
      plannedJoinDate: KEEP_BOTH,
      designation: NULL_BOTH,
      department: NULL_BOTH,
      managerId: KEEP_HR,
      siteId: KEEP_HIDDEN,
      employmentType: KEEP_BOTH,
      status: KEEP_BOTH,
      userId: KEEP_HIDDEN,
      acceptedAt: KEEP_BOTH,
      joinedAt: KEEP_BOTH,
      withdrawnAt: KEEP_BOTH,
      withdrawReason: KEEP_BOTH,
      createdById: KEEP_HIDDEN,
      updatedById: KEEP_HIDDEN,
      convertedById: KEEP_HIDDEN,
      createdAt: KEEP_BOTH,
      updatedAt: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN
    }),

    // Plan 5 D4: the subject never sees a review, any column of it; the HR edition carries them all (D12). The row stays
    // as a stub (checkpoint, dates, reviewer id) once the assessment is erased (D11).
    ...model("HrProbationReview", "userId", "record", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      checkpointDays: KEEP_HR,
      dueOn: KEEP_HR,
      final: KEEP_HR,
      status: KEEP_HR,
      reviewerId: KEEP_HR,
      rating: NULL_HR,
      recommendation: NULL_HR,
      strengths: NULL_HR,
      improvements: NULL_HR,
      remindedAt: KEEP_HIDDEN,
      submittedAt: KEEP_HR,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),

    // The exit (D2-D6). Type, status and days stay: attrition counts (D11). The sealed reason and interview are exported
    // decrypted by the builder (see the header), never as ciphertext.
    ...model("HrExit", "userId", "record", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      type: KEEP_BOTH,
      status: KEEP_BOTH,
      openKey: KEEP_HIDDEN,
      submittedOn: KEEP_BOTH,
      submittedById: KEEP_HR,
      recordedById: KEEP_HR,
      noticeDays: KEEP_BOTH,
      policyLastDay: KEEP_BOTH,
      proposedLastDay: KEEP_BOTH,
      lastWorkingDate: KEEP_BOTH,
      managerAcceptedAt: KEEP_HR,
      managerAcceptedById: KEEP_HR,
      acceptedAt: KEEP_BOTH,
      acceptedById: KEEP_HR,
      requestId: KEEP_HIDDEN,
      makerId: KEEP_HR,
      withdrawnAt: KEEP_BOTH,
      withdrawnById: KEEP_HR,
      completedAt: KEEP_BOTH,
      deactivationBlockedAt: KEEP_HIDDEN,
      reasonEnc: NULL_HIDDEN,
      interviewEnc: NULL_HIDDEN,
      interviewAt: KEEP_HR,
      interviewById: KEEP_HR,
      rehireEligible: NULL_HR,
      fnfStatus: KEEP_HR,
      fnfHandedOffAt: KEEP_HR,
      fnfHandedOffById: KEEP_HR,
      fnfSignedOffAt: KEEP_HR,
      fnfSignedOffById: KEEP_HR,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),

    // The retention case itself: ids, days and a hold code. Kept as the record that the erase happened.
    ...model("HrRetentionCase", "subjectUserId", "record", {
      id: KEEP_HIDDEN,
      subjectKind: KEEP_HIDDEN,
      subjectUserId: KEEP_HIDDEN,
      preJoinerId: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      exitDay: KEEP_HIDDEN,
      nextDueOn: KEEP_HIDDEN,
      holdReason: KEEP_HIDDEN,
      holdUntil: KEEP_HIDDEN,
      heldById: KEEP_HIDDEN,
      heldAt: KEEP_HIDDEN,
      lastErasedAt: KEEP_HIDDEN,
      closedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),

    // hr.* audit rows about the subject (D11): minimal stubs. The self edition shows the action and the time, with the
    // actor as "You" or "HR team" (D12); the HR edition names the actor. Free-text metadata keys are removed.
    ...model("AuditLog", "via_user_entity", "record", {
      action: KEEP_BOTH,
      createdAt: KEEP_BOTH,
      actorId: KEEP_HR,
      metadata: ["remove_audit_keys", false, false]
    })
  ].map((entry) => Object.freeze(entry))
);
