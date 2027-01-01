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
 *     subject, D11), or "via_hiring" (programme phase 2 D13: a position, requisition or approval step that names the person as
 *     its holder, replaced person, requester or approver; phase 3: a job, a referral they made, an entry they wrote), or
 *     "candidate" (phase 3: somebody who applied, no account), or "via_performance" (phase 6: through their HrPerfEntry or
 *     HrImprovementPlan), or "via_support" (phase 7: through their HrCase or HrExpenseClaim), or "via_joining" (phase 5: through
 *     their pre-joiner record, their account, a document of theirs, or an asset they had), or "via_exit" (phase 8: through their HrExit), or "via_training" (through their HrTrainingRecord), or "via_salary" (through their HrSalaryItem, HrSalaryCorrection or HrSalaryDeclaration). HrPayPerson, like User, IS the person: its id is theirs.
 *   - erase (D11): "delete_row" (the row goes: EmployeeProfile), "null", "crypto_shred" (a sealed value made
 *     unreadable for good: HrDocument's data key as DOCUMENT_PURGE does it; HrChangeRequest.payloadEnc set to "",
 *     the column being NOT NULL), "replace_text" ("Erased" / "Former candidate"), "remove_audit_keys" (JSON_REMOVE of
 *     the free-text keys, HR_AUDIT_FREE_TEXT_KEYS, Task 5) or "keep" (ids, codes, days and statuses: attrition
 *     counts, and the stub row's shape).
 *   - retention: "record" (HrmsSettings.hrRecordRetentionYears after exit, D10), "document_type" (the document
 *     type's retentionYearsAfterExit) or "pre_joiner" (the candidate rule, D10) or "candidate" (HrHiringSettings, phase 3)
 *     or "salary" (the tax year of the month plus the years set in Salary and tax, never shorter than "record").
 *   - "candidate_rule": a candidate's own data inside a row that also names staff. This anonymiser leaves it; it is erased, and
 *     exported, by services/hr-hiring/candidates.service.ts on the candidate's own clock.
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
 *
 * NOT HR MODELS EITHER, BUT ERASED: Buddy Chat (Buddy*). services/buddy/subject-record.ts says what goes and what the person's own
 * file carries (investigations: services/buddy/investigations/upkeep.ts; Private chat: services/buddy/private/records.ts); nothing of it is ever in the file HR prepares.
 */

export type HrEraseAction = "delete_row" | "null" | "crypto_shred" | "replace_text" | "remove_audit_keys" | "candidate_rule" | "keep";

export interface HrInventoryColumn {
  model: string;
  column: string;
  subject: "userId" | "subjectUserId" | "preJoinerId" | "via_run" | "via_user_entity" | "via_hiring" | "candidate" | "via_performance" | "via_support" | "via_joining" | "via_exit" | "via_training" | "via_salary";
  erase: HrEraseAction;
  retention: "record" | "document_type" | "pre_joiner" | "candidate" | "salary";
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
  "HrRateLimitCounter",
  // HRMS programme phase 1: the company's structure, numbering and approval chains. Configuration: they name people only by a
  // plain id (a head, an approver, a fallback, who saved), which means nothing once that account is anonymised.
  "HrDepartment",
  "HrGrade",
  "HrDesignation",
  "HrOrgText",
  "HrNumberSeries",
  "HrApprovalChain",
  // Programme phase 2: numbers per department and quarter, and the next code of a series.
  "HrHeadcountPlan",
  "HrCodeCounter",
  // Phase 3: pipelines, reasons, sources and the careers page; the texts of the notices candidates accepted.
  "HrHiringSettings",
  // Phase 4: rounds, letter templates and the rules for offers.
  "HrInterviewOfferSettings",
  // Phase 6: scales and competencies, review cycles (their audience names staff by id only) and claimed reminders (ids, a step, a day).
  "HrPerfSettings",
  "HrPerfCycle",
  "HrPerfReminder",
  "HrCandidateNotice",
  // Phase 5: joining, letter and asset settings; which AI model can read a picture; the register itself, which names holders by id only.
  "HrJoiningSettings",
  "HrImageModelCheck",
  "HrAssetSettings",
  "HrAssetType",
  "HrAsset",
  // Phase 9: one row per topic and day HR sent a reminder about: a code, a day, a count, and who sent it.
  "HrInsightReminder",
  // Phase 8: clearance people and days, pay parts and who works with pay (ids only), and a pay review itself: its sealed budget is
  // the company's figure for a group, and stays; erasePayTx empties the sealed note about it, which can name somebody.
  "HrExitSettings",
  "HrPaySettings",
  "HrPayRound",
  // Phase 7: categories, limits and payers; what the company's own policies say; payment batches and who opened a case last (ids and days).
  "HrHelpdeskSettings",
  "HrCaseSeen",
  "HrExpenseSettings",
  "HrExpenseBatch",
  "HrExpenseBatchClaim",
  "HrPolicySection",
  "HrPolicyText",
  // Phase 7: private reports to the committee. They DO hold personal data, sealed, and are left out here on purpose: they keep their own
  // clock, only the committee may know of them, and every export says so in the same words (services/hr-private-cases/).
  "HrPrivateSettings",
  "HrCommitteeMember",
  "HrCommitteeChange",
  "HrPrivateCase",
  "HrPrivateCaseEvent",
  "HrPrivateCaseReader",
  "HrPrivateCaseFile",
  "HrPrivateCaseAccess",
  // Announcements, surveys and training: the settings, what HR wrote, and the rules. HrSurveyAnswer is an ANONYMOUS answer: no column of it
  // leads to a person, so nothing can be exported or erased for one. That is what the survey promised.
  "HrModuleSettings",
  "HrAnnouncement",
  "HrSurvey",
  "HrSurveyAnswer",
  "HrTrainingCourse",
  "HrTrainingSession",
  "HrTrainingRule",
  "HrBenefitPlan",
  "HrBenefitCost",
  "HrBenefitWindow",
  "HrBenefitInsurerFile",
  // Learning courses: what HR writes, its files, and the rules of a path. What a person does in them is below.
  "HrLearningCourse",
  "HrLearningSection",
  "HrLearningLesson",
  "HrLearningFile",
  "HrLearningFilePart",
  "HrLearningPackage",
  "HrLearningQuestion",
  "HrLearningQuizQuestion",
  "HrLearningPath",
  "HrLearningPathCourse",
  "HrLearningPathRule",
  "HrLearningDraft",
  // Pictures, videos and hashtags beside what HR wrote. Whom a text names is below (HrTextMention).
  "HrMediaItem",
  "HrTextTag",
  // Salary and tax: who works with it and how long it is kept, and the runs. A run holds the company's own totals; what names a person in it is
  // a plain id. HrSalaryEntry is about the company too, but for the kind PERSON.
  "HrSalarySettings",
  "HrSalaryRun",
  "HrSalaryBonusYear",
  "HrSalaryFile",
  // Outside services: the keys of a connected one, and the calls still to make. HrServiceTask.externalId of a call that takes something back
  // is the vendor's reference to a person's check or letter. It has to outlive the erasure here, because the vendor deletes by it, and it
  // goes as soon as that is done or a person says so (hr-connectors/leftovers.ts).
  "HrServiceConnection",
  "HrServiceTask"
]);

/** [erase, exportSelf, exportHr] per column. */
type Spec = readonly [HrEraseAction, boolean, boolean];

const KEEP_HIDDEN: Spec = ["keep", false, false];
const KEEP_BOTH: Spec = ["keep", true, true];
const KEEP_HR: Spec = ["keep", false, true];
const NULL_BOTH: Spec = ["null", true, true];
const NULL_HR: Spec = ["null", false, true];
const NULL_HIDDEN: Spec = ["null", false, false];
const ROW_GONE: Spec = ["delete_row", false, false];
const CANDIDATE_OWN: Spec = ["candidate_rule", false, false];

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
      // Programme phase 5 D2: an ESI number is sealed and masked like a UAN.
      esiEnc: PROFILE_DELETE_HIDDEN,
      esiLast4: PROFILE_DELETE_BOTH,
      parentName: PROFILE_DELETE_BOTH,
      skillCategory: PROFILE_DELETE_BOTH,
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
      decisionNoteEnc: NULL_HIDDEN,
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
      // HR document changes: the person's own words for the document, and the document a proposed copy would replace.
      label: NULL_BOTH,
      proposedFor: KEEP_HIDDEN,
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
      action: KEEP_HIDDEN,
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
      erasedAt: KEEP_HIDDEN,
      employeeCodeReason: NULL_HR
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
      clearanceRules: KEEP_HIDDEN,
      clearanceAskedOn: KEEP_HIDDEN,
      fnfDays: KEEP_HIDDEN,
      fnfDayKind: KEEP_HIDDEN,
      fnfDueOn: KEEP_BOTH,
      fnfPaidOn: KEEP_BOTH,
      fnfPaidById: KEEP_HR,
      fnfRemindedOn: KEEP_HIDDEN,
      settlementVersion: KEEP_HIDDEN,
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

    // Programme phase 2 D13. A position and a requisition belong to the company and stay; what they say about a person goes: the
    // reason of a position that replaces them, the justification of a requisition that does or that they wrote, and the notes on
    // both. The self edition holds what they hold, raised and decided; it never says that somebody is being replaced.
    ...model("HrPosition", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      code: KEEP_BOTH,
      title: KEEP_BOTH,
      departmentId: KEEP_HIDDEN,
      designationId: KEEP_HIDDEN,
      gradeId: KEEP_HIDDEN,
      siteId: KEEP_HIDDEN,
      reportsToId: KEEP_HIDDEN,
      employmentType: KEEP_BOTH,
      budgeted: KEEP_HIDDEN,
      status: KEEP_BOTH,
      targetDate: KEEP_HIDDEN,
      replacementForId: KEEP_HR,
      reason: ["replace_text", false, true],
      holderId: KEEP_HR,
      vacantSince: KEEP_HIDDEN,
      createdById: KEEP_HIDDEN,
      updatedById: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrRequisition", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      code: KEEP_BOTH,
      positionId: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      title: KEEP_BOTH,
      departmentId: KEEP_HIDDEN,
      siteId: KEEP_HIDDEN,
      openings: KEEP_BOTH,
      employmentType: KEEP_BOTH,
      reason: KEEP_HR,
      replacesId: KEEP_HR,
      hireBy: KEEP_BOTH,
      experienceMin: KEEP_HIDDEN,
      experienceMax: KEEP_HIDDEN,
      skills: KEEP_HIDDEN,
      justification: ["replace_text", true, true],
      hiringManagerId: KEEP_HR,
      recruiterId: KEEP_HR,
      description: KEEP_HIDDEN,
      status: KEEP_BOTH,
      inBudget: KEEP_HIDDEN,
      // Phase 4 D16: about the opening, not about anybody. Sealed.
      budgetEnc: KEEP_HIDDEN,
      requestedById: KEEP_HR,
      updatedById: KEEP_HIDDEN,
      createdAt: KEEP_BOTH,
      updatedAt: KEEP_HIDDEN
    }),
    // The run itself: ids, statuses and days.
    ...model("HrApprovalRequest", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      subjectId: KEEP_HIDDEN,
      requestedById: KEEP_HIDDEN,
      submittedById: KEEP_HIDDEN,
      inBudget: KEEP_HIDDEN,
      fallbackId: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      decidedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    // The steps asked of them, with the note they wrote.
    ...model("HrApprovalStep", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      requestId: KEEP_HIDDEN,
      sortOrder: KEEP_HIDDEN,
      approver: KEEP_HIDDEN,
      outcome: KEEP_HIDDEN,
      personId: KEEP_HIDDEN,
      movedFromId: KEEP_HIDDEN,
      escalateAfterDays: KEEP_HIDDEN,
      status: KEEP_BOTH,
      askedAt: KEEP_BOTH,
      dueAt: KEEP_HIDDEN,
      decidedAt: KEEP_BOTH,
      note: NULL_BOTH,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),

    // Programme phase 3 D13. What staff did in hiring: the jobs they run, the people they referred and what they wrote. The self
    // edition never holds a note: it is about a candidate.
    ...model("HrJob", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      code: KEEP_BOTH,
      requisitionId: KEEP_HIDDEN,
      slug: KEEP_HIDDEN,
      title: KEEP_BOTH,
      departmentId: KEEP_HIDDEN,
      hiringManagerId: KEEP_HR,
      openings: KEEP_HIDDEN,
      employmentType: KEEP_HIDDEN,
      hireBy: KEEP_HIDDEN,
      recruiterId: KEEP_HR,
      description: KEEP_HIDDEN,
      skills: KEEP_HIDDEN,
      experienceMin: KEEP_HIDDEN,
      experienceMax: KEEP_HIDDEN,
      location: KEEP_HIDDEN,
      workMode: KEEP_HIDDEN,
      visibility: KEEP_HIDDEN,
      status: KEEP_BOTH,
      closeReason: KEEP_HIDDEN,
      closesOn: KEEP_HIDDEN,
      pipelineId: KEEP_HIDDEN,
      stages: KEEP_HIDDEN,
      questions: KEEP_HIDDEN,
      interviewPlan: KEEP_HIDDEN,
      openedAt: KEEP_BOTH,
      closedAt: KEEP_BOTH,
      createdById: KEEP_HIDDEN,
      updatedById: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrApplication", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      jobId: KEEP_HIDDEN,
      candidateId: KEEP_HIDDEN,
      activeKey: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      stageId: KEEP_HIDDEN,
      stageAt: KEEP_HIDDEN,
      reachedKind: KEEP_HIDDEN,
      source: KEEP_HIDDEN,
      appliedAt: KEEP_BOTH,
      hiredAt: KEEP_HIDDEN,
      sentName: CANDIDATE_OWN,
      sentPhone: CANDIDATE_OWN,
      currentCompany: CANDIDATE_OWN,
      currentTitle: CANDIDATE_OWN,
      experienceYears: CANDIDATE_OWN,
      noticeDays: CANDIDATE_OWN,
      location: CANDIDATE_OWN,
      expectedPayEnc: CANDIDATE_OWN,
      answers: CANDIDATE_OWN,
      noticeHash: KEEP_HIDDEN,
      noticeAcceptedAt: KEEP_HIDDEN,
      keepForOtherJobs: KEEP_HIDDEN,
      noticeDueAt: KEEP_HIDDEN,
      noticeSentAt: KEEP_HIDDEN,
      resumeRefused: KEEP_HIDDEN,
      ipHash: CANDIDATE_OWN,
      addedById: KEEP_HIDDEN,
      referredById: KEEP_HIDDEN,
      referralRelationship: NULL_BOTH,
      referralNote: NULL_BOTH,
      rejectionReasonId: KEEP_HIDDEN,
      rejectedAt: KEEP_HIDDEN,
      rejectedById: KEEP_HIDDEN,
      evidence: CANDIDATE_OWN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrApplicationEvent", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      applicationId: KEEP_HIDDEN,
      kind: KEEP_BOTH,
      at: KEEP_BOTH,
      byId: KEEP_HIDDEN,
      fromStageId: KEEP_HIDDEN,
      toStageId: KEEP_HIDDEN,
      text: NULL_HR
    }),
    // Programme phase 4 D30. Who interviewed, prepared, sent and recorded: by id, on the company's rows. What they say about the
    // candidate is the candidate's: hr-offers/erase.ts empties it with the candidate, and an offer also with the pre-joiner or the
    // employee it brought in.
    ...model("HrInterview", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      applicationId: KEEP_HIDDEN,
      jobId: KEEP_HIDDEN,
      roundId: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      roundName: KEEP_BOTH,
      guidance: KEEP_HIDDEN,
      skills: KEEP_HIDDEN,
      status: KEEP_BOTH,
      startsAt: KEEP_BOTH,
      endsAt: KEEP_BOTH,
      timeZone: KEEP_HIDDEN,
      mode: KEEP_HIDDEN,
      link: CANDIDATE_OWN,
      place: CANDIDATE_OWN,
      note: CANDIDATE_OWN,
      sequence: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      candidateTold: KEEP_HIDDEN,
      candidateInvited: KEEP_HIDDEN,
      noShow: KEEP_HIDDEN,
      cancelNote: CANDIDATE_OWN,
      feedbackDueAt: KEEP_HIDDEN,
      recruiterRemindedAt: KEEP_HIDDEN,
      createdById: KEEP_HIDDEN,
      updatedById: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrInterviewer", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      interviewId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      reminders: KEEP_HIDDEN,
      remindedAt: KEEP_HIDDEN,
      askedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrScorecard", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      interviewId: KEEP_HIDDEN,
      interviewerId: KEEP_HIDDEN,
      version: KEEP_BOTH,
      skills: CANDIDATE_OWN,
      strengths: CANDIDATE_OWN,
      concerns: CANDIDATE_OWN,
      recommendation: CANDIDATE_OWN,
      notes: CANDIDATE_OWN,
      submittedAt: KEEP_BOTH,
      reopenedAt: KEEP_HIDDEN,
      reopenedById: KEEP_HIDDEN,
      reopenedReason: CANDIDATE_OWN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrOffer", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      code: KEEP_BOTH,
      applicationId: KEEP_HIDDEN,
      candidateId: KEEP_HIDDEN,
      jobId: KEEP_HIDDEN,
      departmentId: KEEP_HIDDEN,
      positionId: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      status: KEEP_BOTH,
      version: KEEP_HIDDEN,
      seen: KEEP_HIDDEN,
      expiresOn: KEEP_HIDDEN,
      tokenHash: CANDIDATE_OWN,
      sentAt: KEEP_BOTH,
      openedAt: KEEP_HIDDEN,
      answeredAt: KEEP_HIDDEN,
      answerIpHash: CANDIDATE_OWN,
      recordedById: KEEP_HIDDEN,
      recordedHow: CANDIDATE_OWN,
      declineReason: KEEP_HIDDEN,
      declineNote: CANDIDATE_OWN,
      withdrawNote: CANDIDATE_OWN,
      preJoinerId: KEEP_HIDDEN,
      positionFilled: KEEP_HIDDEN,
      letterDocumentId: KEEP_HIDDEN,
      letterFiledAt: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      preparedById: KEEP_HIDDEN,
      updatedById: KEEP_HIDDEN,
      createdAt: KEEP_BOTH,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrOfferVersion", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      offerId: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      letterName: CANDIDATE_OWN,
      designation: KEEP_HIDDEN,
      gradeId: KEEP_HIDDEN,
      joiningDate: KEEP_HIDDEN,
      siteId: KEEP_HIDDEN,
      managerId: KEEP_HIDDEN,
      employmentType: KEEP_HIDDEN,
      contractEndsOn: KEEP_HIDDEN,
      expiresOn: KEEP_HIDDEN,
      payEnc: CANDIDATE_OWN,
      letterEnc: CANDIDATE_OWN,
      submittedAt: KEEP_HIDDEN,
      submittedById: KEEP_HIDDEN,
      sentAt: KEEP_HIDDEN,
      outcome: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrOfferEvent", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      offerId: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      at: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      version: KEEP_HIDDEN
    }),
    ...model("HrCandidate", "candidate", "candidate", {
      id: KEEP_HIDDEN,
      email: CANDIDATE_OWN,
      name: CANDIDATE_OWN,
      phone: CANDIDATE_OWN,
      phoneKey: CANDIDATE_OWN,
      talentPool: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrCandidateFile", "candidate", "candidate", {
      id: KEEP_HIDDEN,
      applicationId: KEEP_HIDDEN,
      currentKey: KEEP_HIDDEN,
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sha256: CANDIDATE_OWN,
      storageKey: CANDIDATE_OWN,
      dataKeyEnc: CANDIDATE_OWN,
      uploadedById: KEEP_HIDDEN,
      shreddedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),

    // A bulk résumé upload: rows until they are saved or removed, at most 7 days (hr-hiring/bulk/store.ts).
    ...model("HrResumeBatch", "candidate", "candidate", {
      id: KEEP_HIDDEN,
      jobId: KEEP_HIDDEN,
      createdById: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      confirmedAt: KEEP_HIDDEN,
      busyUntil: KEEP_HIDDEN,
      expiresAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrResumeBatchItem", "candidate", "candidate", {
      id: KEEP_HIDDEN,
      batchId: KEEP_HIDDEN,
      position: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      reason: KEEP_HIDDEN,
      detailsEnc: CANDIDATE_OWN,
      applicationId: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),

    // Programme phase 6 D22: goals, reviews and improvement plans about the person. Peer feedback they wrote about others stays with
    // those people. Both editions carry them as derived keys (hr-performance/subject-export.ts), by who may see what now.
    ...model("HrPerfEntry", "userId", "record", {
      id: KEEP_HIDDEN,
      cycleId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      reviewerId: KEEP_HIDDEN,
      reviewerNamed: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      departmentId: KEEP_HIDDEN,
      departmentName: KEEP_HIDDEN,
      gradeId: KEEP_HIDDEN,
      goalsLeftOut: KEEP_HIDDEN,
      finalRating: NULL_HIDDEN,
      lockedAt: KEEP_HIDDEN,
      publishedAt: KEEP_HIDDEN,
      acknowledgedAt: KEEP_HIDDEN,
      acknowledgementComment: NULL_HIDDEN,
      hrNotes: NULL_HIDDEN,
      managerToldId: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrPerfSheet", "via_performance", "record", {
      entryId: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      goals: NULL_HIDDEN,
      sentGoals: NULL_HIDDEN,
      savedAt: KEEP_HIDDEN,
      submittedAt: KEEP_HIDDEN,
      decidedAt: KEEP_HIDDEN,
      decidedById: KEEP_HIDDEN,
      note: NULL_HIDDEN
    }),
    ...model("HrPerfGoalChange", "via_performance", "record", {
      id: KEEP_HIDDEN,
      entryId: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      reason: NULL_HIDDEN,
      beforeGoals: NULL_HIDDEN,
      afterGoals: NULL_HIDDEN,
      requestedAt: KEEP_HIDDEN,
      decidedAt: KEEP_HIDDEN,
      decidedById: KEEP_HIDDEN,
      note: NULL_HIDDEN
    }),
    ...model("HrPerfCheckIn", "via_performance", "record", {
      id: KEEP_HIDDEN,
      entryId: KEEP_HIDDEN,
      goalId: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      progress: NULL_HIDDEN,
      status: KEEP_HIDDEN,
      comment: NULL_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrPerfReview", "via_performance", "record", {
      id: KEEP_HIDDEN,
      entryId: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      content: NULL_HIDDEN,
      score: NULL_HIDDEN,
      workFacts: NULL_HIDDEN,
      byId: KEEP_HIDDEN,
      savedAt: KEEP_HIDDEN,
      submittedAt: KEEP_HIDDEN,
      returnedNote: NULL_HIDDEN
    }),
    ...model("HrPerfPeerRequest", "via_performance", "record", {
      id: KEEP_HIDDEN,
      entryId: KEEP_HIDDEN,
      cycleId: KEEP_HIDDEN,
      authorId: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      strengths: NULL_HIDDEN,
      improvements: NULL_HIDDEN
    }),
    ...model("HrPerfRatingChange", "via_performance", "record", {
      id: KEEP_HIDDEN,
      entryId: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      fromRating: NULL_HIDDEN,
      toRating: NULL_HIDDEN,
      reason: NULL_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrImprovementPlan", "userId", "record", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      managerId: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      startsOn: KEEP_HIDDEN,
      endsOn: KEEP_HIDDEN,
      reviewDates: KEEP_HIDDEN,
      reason: NULL_HIDDEN,
      targets: NULL_HIDDEN,
      support: NULL_HIDDEN,
      createdById: KEEP_HIDDEN,
      startedById: KEEP_HIDDEN,
      startedAt: KEEP_HIDDEN,
      readAt: KEEP_HIDDEN,
      extensions: NULL_HIDDEN,
      outcome: NULL_HIDDEN,
      outcomeNote: NULL_HIDDEN,
      closedById: KEEP_HIDDEN,
      closedAt: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrImprovementPlanNote", "via_performance", "record", {
      id: KEEP_HIDDEN,
      planId: KEEP_HIDDEN,
      reviewDate: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      progress: NULL_HIDDEN,
      note: NULL_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),

    // Programme phase 7 D32: help requests and expense claims. Both editions carry them as derived keys (hr-helpdesk/subject-record.ts,
    // hr-expenses/subject-record.ts); a request somebody raised for them says so by name in HR's edition only.
    ...model("HrCase", "via_support", "record", {
      id: KEEP_HIDDEN,
      code: KEEP_HIDDEN,
      personId: KEEP_HIDDEN,
      raisedById: KEEP_HIDDEN,
      categoryId: KEEP_HIDDEN,
      subject: ["replace_text", false, false],
      detailsEnc: NULL_HIDDEN,
      priority: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      assigneeId: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      targetMinutes: KEEP_HIDDEN,
      dueAt: KEEP_HIDDEN,
      minutesLeft: KEEP_HIDDEN,
      waitingSince: KEEP_HIDDEN,
      remindedAt: KEEP_HIDDEN,
      escalatedAt: KEEP_HIDDEN,
      resolvedAt: KEEP_HIDDEN,
      closedAt: KEEP_HIDDEN,
      rating: KEEP_HIDDEN,
      ratingCommentEnc: NULL_HIDDEN,
      personNewsAt: KEEP_HIDDEN,
      deskNewsAt: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrCaseEvent", "via_support", "record", {
      id: KEEP_HIDDEN,
      caseId: KEEP_HIDDEN,
      seq: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      at: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      textEnc: NULL_HIDDEN,
      fromText: NULL_HIDDEN,
      toText: NULL_HIDDEN
    }),
    ...model("HrCaseFile", "via_support", "record", {
      id: KEEP_HIDDEN,
      caseId: KEEP_HIDDEN,
      eventId: KEEP_HIDDEN,
      nameEnc: NULL_HIDDEN,
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sha256: NULL_HIDDEN,
      storageKey: KEEP_HIDDEN,
      dataKeyEnc: ["crypto_shred", false, false],
      uploadedById: KEEP_HIDDEN,
      shreddedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrExpenseClaim", "via_support", "record", {
      id: KEEP_HIDDEN,
      code: KEEP_HIDDEN,
      personId: KEEP_HIDDEN,
      title: ["replace_text", false, false],
      projectId: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      currency: KEEP_HIDDEN,
      total: KEEP_HIDDEN,
      billableTotal: KEEP_HIDDEN,
      rates: KEEP_HIDDEN,
      submittedAt: KEEP_HIDDEN,
      approvedAt: KEEP_HIDDEN,
      paidAt: KEEP_HIDDEN,
      returnedAt: KEEP_HIDDEN,
      returnedById: KEEP_HIDDEN,
      returnNote: NULL_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrExpenseLine", "via_support", "record", {
      id: KEEP_HIDDEN,
      claimId: KEEP_HIDDEN,
      lineId: KEEP_HIDDEN,
      seq: KEEP_HIDDEN,
      date: KEEP_HIDDEN,
      categoryId: KEEP_HIDDEN,
      amount: KEEP_HIDDEN,
      currency: KEEP_HIDDEN,
      rate: KEEP_HIDDEN,
      converted: KEEP_HIDDEN,
      units: KEEP_HIDDEN,
      note: ["replace_text", false, false],
      reason: ["replace_text", false, false],
      billable: KEEP_HIDDEN
    }),
    ...model("HrExpenseReceipt", "via_support", "record", {
      id: KEEP_HIDDEN,
      claimId: KEEP_HIDDEN,
      lineId: KEEP_HIDDEN,
      nameEnc: NULL_HIDDEN,
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sourceSha256: NULL_HIDDEN,
      sha256: NULL_HIDDEN,
      storageKey: KEEP_HIDDEN,
      dataKeyEnc: ["crypto_shred", false, false],
      shreddedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),

    // Programme phase 5 D33: joining, letters and equipment. Both editions carry them as derived keys (hr-joining/subject-record.ts,
    // hr-assets/subject-record.ts). The background check says "ask HR" in the person's own copy, whether there is one or not.
    ...model("HrJoinerLink", "via_joining", "record", {
      id: ROW_GONE,
      preJoinerId: ROW_GONE,
      tokenHash: ROW_GONE,
      expiresOn: ROW_GONE,
      reason: ROW_GONE,
      mailedAt: ROW_GONE,
      endedAt: ROW_GONE,
      createdById: ROW_GONE,
      createdAt: ROW_GONE
    }),
    ...model("HrJoinerPortal", "via_joining", "record", {
      preJoinerId: ROW_GONE,
      employmentType: ROW_GONE,
      rules: ROW_GONE,
      openedAt: ROW_GONE,
      again: ROW_GONE,
      cannotJoinAt: ROW_GONE,
      cannotJoinEnc: ROW_GONE,
      remindedAt: ROW_GONE,
      mailsDue: ROW_GONE,
      mailDueAt: ROW_GONE,
      mailAttempts: ROW_GONE,
      accessEndedAt: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrJoinerDetails", "via_joining", "record", {
      preJoinerId: ROW_GONE,
      userId: ROW_GONE,
      dataEnc: ROW_GONE,
      given: ROW_GONE,
      state: ROW_GONE,
      requestId: ROW_GONE,
      tryAt: ROW_GONE,
      attempts: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrJoinerPolicyRead", "via_joining", "record", {
      id: ROW_GONE,
      preJoinerId: ROW_GONE,
      policyId: ROW_GONE,
      versionId: ROW_GONE,
      openedAt: ROW_GONE,
      acceptedAt: ROW_GONE
    }),
    ...model("HrJoinerQuestion", "via_joining", "record", {
      id: ROW_GONE,
      preJoinerId: ROW_GONE,
      textEnc: ROW_GONE,
      askedAt: ROW_GONE,
      answerEnc: ROW_GONE,
      answeredAt: ROW_GONE,
      answeredById: ROW_GONE
    }),
    ...model("HrDocumentHint", "via_joining", "record", {
      documentId: ROW_GONE,
      photo: ROW_GONE,
      ai: ROW_GONE,
      checkedAt: ROW_GONE,
      createdAt: ROW_GONE
    }),
    ...model("HrJoiningPlan", "via_joining", "record", {
      id: ROW_GONE,
      preJoinerId: ROW_GONE,
      userId: ROW_GONE,
      buddyId: ROW_GONE,
      firstWeek: ROW_GONE,
      goals: ROW_GONE,
      version: ROW_GONE,
      createdById: ROW_GONE,
      updatedById: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrBackgroundCheck", "via_joining", "record", {
      id: ROW_GONE,
      preJoinerId: ROW_GONE,
      userId: ROW_GONE,
      status: ROW_GONE,
      provider: ROW_GONE,
      agreedAt: ROW_GONE,
      noteEnc: ROW_GONE,
      reportDocumentId: ROW_GONE,
      version: ROW_GONE,
      updatedById: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrLetter", "via_joining", "record", {
      id: KEEP_HIDDEN,
      code: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      draftKey: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      seen: KEEP_HIDDEN,
      preJoinerId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      personName: ["replace_text", false, false],
      letterDate: KEEP_HIDDEN,
      skillCategory: KEEP_HIDDEN,
      contractEndsOn: KEEP_HIDDEN,
      confirmedOn: KEEP_HIDDEN,
      usesPay: KEEP_HIDDEN,
      letterEnc: NULL_HIDDEN,
      payEnc: NULL_HIDDEN,
      issuedAt: KEEP_HIDDEN,
      issuedById: KEEP_HIDDEN,
      documentId: KEEP_HIDDEN,
      filedAt: KEEP_HIDDEN,
      filingTriedAt: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdById: KEEP_HIDDEN,
      updatedById: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrAssetIssue", "userId", "record", {
      id: KEEP_HIDDEN,
      assetId: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      issuedOn: KEEP_HIDDEN,
      issuedById: KEEP_HIDDEN,
      conditionOut: KEEP_HIDDEN,
      note: ["replace_text", false, false],
      dueBackOn: KEEP_HIDDEN,
      confirmText: KEEP_HIDDEN,
      confirmState: KEEP_HIDDEN,
      confirmedAt: KEEP_HIDDEN,
      confirmNote: ["replace_text", false, false],
      confirmRemindedAt: KEEP_HIDDEN,
      remindedOn: KEEP_HIDDEN,
      returnedOn: KEEP_HIDDEN,
      receivedById: KEEP_HIDDEN,
      conditionIn: KEEP_HIDDEN,
      ended: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrAssetEvent", "via_joining", "record", {
      id: KEEP_HIDDEN,
      assetId: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      at: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      note: ["replace_text", false, false]
    }),

    // Programme phase 8 D27: the clearance and handover of an exit, and pay. Their export rows come from hr-exit-work/ and hr-pay/subject-record.ts.
    ...model("HrExitClearance", "via_exit", "record", {
      id: KEEP_HIDDEN,
      exitId: KEEP_HIDDEN,
      area: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      noteEnc: NULL_HIDDEN,
      clearedById: KEEP_HIDDEN,
      clearedAt: KEEP_HIDDEN,
      remindedOn: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrExitHandover", "via_exit", "record", {
      id: KEEP_HIDDEN,
      exitId: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      itemId: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      newOwnerId: KEEP_HIDDEN,
      note: NULL_HIDDEN,
      plannedById: KEEP_HIDDEN,
      doneAt: KEEP_HIDDEN,
      doneById: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrPayPerson", "userId", "record", {
      id: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrPayRecord", "userId", "record", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      effectiveFrom: KEEP_HIDDEN,
      liveKey: KEEP_HIDDEN,
      payEnc: NULL_HIDDEN,
      noteEnc: NULL_HIDDEN,
      reason: KEEP_HIDDEN,
      source: KEEP_HIDDEN,
      offerId: KEEP_HIDDEN,
      roundId: KEEP_HIDDEN,
      requestId: KEEP_HIDDEN,
      preparedById: KEEP_HIDDEN,
      approvedById: KEEP_HIDDEN,
      approvedAt: KEEP_HIDDEN,
      endedAs: KEEP_HIDDEN,
      endedAt: KEEP_HIDDEN,
      endRequestId: KEEP_HIDDEN,
      toldOn: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrPayRoundLine", "userId", "record", {
      id: KEEP_HIDDEN,
      roundId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      baseRecordId: KEEP_HIDDEN,
      decision: KEEP_HIDDEN,
      effectiveFrom: KEEP_HIDDEN,
      payEnc: NULL_HIDDEN,
      noteEnc: NULL_HIDDEN,
      designationId: KEEP_HIDDEN,
      writerIds: KEEP_HIDDEN,
      applied: KEEP_HIDDEN,
      leftOut: KEEP_HIDDEN,
      promotedAt: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),

    // Announcements. The export rows come from hr-announcements/subject-record.ts.
    ...model("HrAnnouncementReceipt", "userId", "record", {
      announcementId: ROW_GONE,
      userId: ROW_GONE,
      toldAt: ROW_GONE,
      readAt: ROW_GONE,
      confirmedAt: ROW_GONE,
      confirmedRound: ROW_GONE,
      remindedAt: ROW_GONE,
      reminders: ROW_GONE
    }),

    // Surveys. An anonymous answer is about nobody (HrSurveyAnswer above). The export rows come from hr-surveys/subject-record.ts.
    ...model("HrSurveyInvite", "userId", "record", {
      surveyId: ROW_GONE,
      userId: ROW_GONE,
      told: ROW_GONE,
      answered: ROW_GONE
    }),
    ...model("HrSurveyNamedAnswer", "userId", "record", {
      id: ROW_GONE,
      surveyId: ROW_GONE,
      userId: ROW_GONE,
      answersEnc: ROW_GONE,
      answeredAt: ROW_GONE
    }),

    // Training. The export rows come from hr-training/subject-record.ts.
    ...model("HrTrainingRecord", "userId", "record", {
      id: ROW_GONE,
      courseId: ROW_GONE,
      userId: ROW_GONE,
      openKey: ROW_GONE,
      status: ROW_GONE,
      dueOn: ROW_GONE,
      ruleId: ROW_GONE,
      assignedById: ROW_GONE,
      sessionId: ROW_GONE,
      completedOn: ROW_GONE,
      completedById: ROW_GONE,
      expiresOn: ROW_GONE,
      returnNote: ROW_GONE,
      perfEntryId: ROW_GONE,
      goalId: ROW_GONE,
      toldAt: ROW_GONE,
      dueRemindedAt: ROW_GONE,
      expiryRemindedAt: ROW_GONE,
      version: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrTrainingCertificate", "via_training", "record", {
      id: KEEP_HIDDEN,
      recordId: KEEP_HIDDEN,
      nameEnc: NULL_HIDDEN,
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sha256: NULL_HIDDEN,
      storageKey: KEEP_HIDDEN,
      dataKeyEnc: ["crypto_shred", false, false],
      shreddedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),

    // Benefits. The export rows come from hr-benefits/subject-record.ts. What a closed insurer file said stays as an empty line.
    ...model("HrBenefitEvent", "userId", "record", {
      id: ROW_GONE,
      userId: ROW_GONE,
      openKey: ROW_GONE,
      detailsEnc: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrBenefitFamilyMember", "userId", "record", {
      id: ROW_GONE,
      userId: ROW_GONE,
      detailsEnc: ROW_GONE,
      agreedEnc: ROW_GONE,
      pendingEnc: ROW_GONE,
      removedAt: ROW_GONE,
      version: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrBenefitEnrolment", "userId", "record", {
      id: ROW_GONE,
      userId: ROW_GONE,
      slot: ROW_GONE,
      choice: ROW_GONE,
      planId: ROW_GONE,
      level: ROW_GONE,
      costId: ROW_GONE,
      currency: ROW_GONE,
      employeeAmount: ROW_GONE,
      employerAmount: ROW_GONE,
      allowanceAmount: ROW_GONE,
      occasionKind: ROW_GONE,
      occasionId: ROW_GONE,
      status: ROW_GONE,
      openKey: ROW_GONE,
      startsOn: ROW_GONE,
      endsOn: ROW_GONE,
      endReason: ROW_GONE,
      leftOn: ROW_GONE,
      leftFinal: ROW_GONE,
      deskToldAt: ROW_GONE,
      decidedById: ROW_GONE,
      decidedAt: ROW_GONE,
      rejectReason: ROW_GONE,
      memberNumberEnc: ROW_GONE,
      version: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrBenefitCovered", "userId", "record", {
      enrolmentId: ROW_GONE,
      memberId: ROW_GONE,
      userId: ROW_GONE
    }),
    ...model("HrBenefitNominee", "userId", "record", {
      id: ROW_GONE,
      enrolmentId: ROW_GONE,
      userId: ROW_GONE,
      position: ROW_GONE,
      detailsEnc: ROW_GONE
    }),
    ...model("HrBenefitFile", "userId", "record", {
      id: KEEP_HIDDEN,
      planId: KEEP_HIDDEN,
      enrolmentId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      nameEnc: NULL_HIDDEN,
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sha256: NULL_HIDDEN,
      storageKey: KEEP_HIDDEN,
      dataKeyEnc: ["crypto_shred", false, false],
      shreddedAt: KEEP_HIDDEN,
      uploadedById: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrBenefitInsurerLine", "userId", "record", {
      id: KEEP_HIDDEN,
      fileId: KEEP_HIDDEN,
      planId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      enrolmentId: KEEP_HIDDEN,
      memberKey: KEEP_HIDDEN,
      position: KEEP_HIDDEN,
      change: KEEP_HIDDEN,
      detailsEnc: NULL_HIDDEN
    }),

    // Learning courses. The export rows come from hr-learning/subject-record.ts.
    ...model("HrLearningProgress", "userId", "record", {
      recordId: ROW_GONE,
      lessonId: ROW_GONE,
      userId: ROW_GONE,
      openedAt: ROW_GONE,
      doneAt: ROW_GONE,
      positionSeconds: ROW_GONE,
      extraAttempts: ROW_GONE,
      scorm: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrLearningAttempt", "userId", "record", {
      id: ROW_GONE,
      recordId: ROW_GONE,
      lessonId: ROW_GONE,
      userId: ROW_GONE,
      number: ROW_GONE,
      openKey: ROW_GONE,
      sheetEnc: ROW_GONE,
      answersEnc: ROW_GONE,
      passPercent: ROW_GONE,
      startedAt: ROW_GONE,
      endsAt: ROW_GONE,
      finishedAt: ROW_GONE,
      scorePercent: ROW_GONE,
      passed: ROW_GONE,
      late: ROW_GONE
    }),
    ...model("HrLearningPathEnrolment", "userId", "record", {
      id: ROW_GONE,
      pathId: ROW_GONE,
      userId: ROW_GONE,
      status: ROW_GONE,
      ruleId: ROW_GONE,
      assignedById: ROW_GONE,
      createdAt: ROW_GONE,
      completedAt: ROW_GONE,
      doneToldAt: ROW_GONE
    }),
    ...model("HrLearningAuthor", "userId", "record", {
      kind: ROW_GONE,
      subjectId: ROW_GONE,
      userId: ROW_GONE,
      createdAt: ROW_GONE
    }),
    // Whom an announcement, a survey or a lesson names. The id in the text goes with the row.
    ...model("HrTextMention", "userId", "record", {
      ownerKind: ROW_GONE,
      ownerId: ROW_GONE,
      userId: ROW_GONE,
      current: ROW_GONE,
      told: ROW_GONE
    }),
    ...model("HrLearningCertificate", "userId", "record", {
      id: ROW_GONE,
      number: ROW_GONE,
      recordId: ROW_GONE,
      courseId: ROW_GONE,
      userId: ROW_GONE,
      personName: ROW_GONE,
      courseTitle: ROW_GONE,
      issuedOn: ROW_GONE,
      expiresOn: ROW_GONE,
      createdAt: ROW_GONE
    }),
    ...model("HrLearningSuggestion", "userId", "record", {
      id: ROW_GONE,
      courseId: ROW_GONE,
      userId: ROW_GONE,
      managerId: ROW_GONE,
      openKey: ROW_GONE,
      note: ROW_GONE,
      status: ROW_GONE,
      createdAt: ROW_GONE,
      answeredAt: ROW_GONE
    }),

    // Salary and tax. The export rows come from hr-salary/subject-record.ts, which also has the clock of these records.
    ...model("HrSalaryEntry", "userId", "salary", {
      id: ROW_GONE,
      kind: ROW_GONE,
      subject: ROW_GONE,
      name: ROW_GONE,
      userId: ROW_GONE,
      fromMonth: ROW_GONE,
      state: ROW_GONE,
      liveKey: ROW_GONE,
      values: ROW_GONE,
      detailsEnc: ROW_GONE,
      proposedById: ROW_GONE,
      decidedById: ROW_GONE,
      decidedAt: ROW_GONE,
      noteEnc: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrSalaryItem", "userId", "salary", {
      id: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      month: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      detailsEnc: NULL_HIDDEN,
      writerIds: KEEP_HIDDEN,
      fromRunId: KEEP_HIDDEN,
      createdById: KEEP_HIDDEN,
      updatedById: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryGiveUp", "via_salary", "salary", {
      id: KEEP_HIDDEN,
      itemId: KEEP_HIDDEN,
      correctionId: KEEP_HIDDEN,
      how: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      inRunId: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryMovement", "via_salary", "salary", {
      id: KEEP_HIDDEN,
      itemId: KEEP_HIDDEN,
      runId: KEEP_HIDDEN,
      month: KEEP_HIDDEN,
      amountsEnc: NULL_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryResult", "userId", "salary", {
      id: KEEP_HIDDEN,
      runId: KEEP_HIDDEN,
      calcId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      refusalCode: KEEP_HIDDEN,
      refusalEnc: NULL_HIDDEN,
      mac: KEEP_HIDDEN,
      ruleIds: KEEP_HIDDEN,
      engineVersion: KEEP_HIDDEN,
      inputEnc: NULL_HIDDEN,
      resultEnc: NULL_HIDDEN,
      sumsEnc: NULL_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryBonusLine", "userId", "salary", {
      id: KEEP_HIDDEN,
      bonusId: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      dataEnc: NULL_HIDDEN,
      itemId: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),
    ...model("HrSalarySettlement", "userId", "salary", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      exitId: KEEP_HIDDEN,
      liveKey: KEEP_HIDDEN,
      lastDay: KEEP_HIDDEN,
      decisionsEnc: NULL_HIDDEN,
      decidedById: KEEP_HIDDEN,
      wagesDueOn: KEEP_HIDDEN,
      gratuityDueOn: KEEP_HIDDEN,
      wagesPaidOn: KEEP_HIDDEN,
      wagesRef: KEEP_HIDDEN,
      gratuityPaidOn: KEEP_HIDDEN,
      gratuityRef: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryNote", "userId", "salary", {
      id: ROW_GONE,
      runId: ROW_GONE,
      userId: ROW_GONE,
      code: ROW_GONE,
      mac: ROW_GONE,
      noteEnc: ROW_GONE,
      createdById: ROW_GONE,
      createdAt: ROW_GONE,
      updatedAt: ROW_GONE
    }),
    ...model("HrSalaryCorrection", "userId", "salary", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      forMonth: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      mac: KEEP_HIDDEN,
      detailsEnc: NULL_HIDDEN,
      noteEnc: NULL_HIDDEN,
      decidedById: KEEP_HIDDEN,
      decidedAt: KEEP_HIDDEN,
      inRunId: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryDeclaration", "userId", "salary", {
      id: KEEP_HIDDEN,
      userId: KEEP_HIDDEN,
      taxYear: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      submittedAt: KEEP_HIDDEN,
      openUntil: NULL_HIDDEN,
      openedById: KEEP_HIDDEN,
      erasedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryTaxChoice", "via_salary", "salary", {
      id: ROW_GONE,
      declarationId: ROW_GONE,
      liveKey: ROW_GONE,
      regime: ROW_GONE,
      chosenAt: ROW_GONE
    }),
    ...model("HrSalaryClaim", "via_salary", "salary", {
      id: KEEP_HIDDEN,
      declarationId: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      detailsEnc: NULL_HIDDEN,
      reasonEnc: NULL_HIDDEN,
      decidedById: KEEP_HIDDEN,
      decidedAt: KEEP_HIDDEN,
      withdrawnAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryPreviousIncome", "via_salary", "salary", {
      id: KEEP_HIDDEN,
      declarationId: KEEP_HIDDEN,
      state: KEEP_HIDDEN,
      detailsEnc: NULL_HIDDEN,
      reasonEnc: NULL_HIDDEN,
      decidedById: KEEP_HIDDEN,
      decidedAt: KEEP_HIDDEN,
      withdrawnAt: KEEP_HIDDEN,
      replacesId: KEEP_HIDDEN,
      releasedAt: KEEP_HIDDEN,
      releasedById: KEEP_HIDDEN,
      changeReasonEnc: NULL_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrSalaryProof", "via_salary", "salary", {
      id: KEEP_HIDDEN,
      declarationId: KEEP_HIDDEN,
      itemId: KEEP_HIDDEN,
      nameEnc: NULL_HIDDEN,
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sha256: NULL_HIDDEN,
      storageKey: KEEP_HIDDEN,
      dataKeyEnc: ["crypto_shred", false, false],
      shreddedAt: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
    }),

    // Outside services for hiring: what they say about somebody is the candidate's, and goes and is exported with the candidate
    // (hr-connectors/life.ts). A signed letter that was accepted is also a document of the person by then.
    ...model("HrServiceRequest", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      jobId: KEEP_HIDDEN,
      applicationId: KEEP_HIDDEN,
      offerId: KEEP_HIDDEN,
      offerVersion: KEEP_HIDDEN,
      provider: KEEP_HIDDEN,
      status: KEEP_HIDDEN,
      title: CANDIDATE_OWN,
      url: CANDIDATE_OWN,
      externalId: CANDIDATE_OWN,
      maybeSent: KEEP_HIDDEN,
      sentHash: KEEP_HIDDEN,
      checks: CANDIDATE_OWN,
      consentOn: CANDIDATE_OWN,
      consentHow: CANDIDATE_OWN,
      consentById: KEEP_HIDDEN,
      consentWithdrawnOn: CANDIDATE_OWN,
      result: CANDIDATE_OWN,
      noteEnc: CANDIDATE_OWN,
      errorCode: KEEP_HIDDEN,
      openKey: KEEP_HIDDEN,
      openedOn: KEEP_HIDDEN,
      doneAt: KEEP_HIDDEN,
      createdById: KEEP_HIDDEN,
      version: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN,
      updatedAt: KEEP_HIDDEN
    }),
    ...model("HrServiceEvent", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      kind: KEEP_HIDDEN,
      requestId: KEEP_HIDDEN,
      direction: KEEP_HIDDEN,
      action: KEEP_HIDDEN,
      outcome: KEEP_HIDDEN,
      code: KEEP_HIDDEN,
      byId: KEEP_HIDDEN,
      deliveryKey: KEEP_HIDDEN,
      at: KEEP_HIDDEN
    }),
    ...model("HrServiceFile", "via_hiring", "record", {
      id: KEEP_HIDDEN,
      requestId: KEEP_HIDDEN,
      nameEnc: CANDIDATE_OWN,
      mime: KEEP_HIDDEN,
      sizeBytes: KEEP_HIDDEN,
      sha256: CANDIDATE_OWN,
      storageKey: KEEP_HIDDEN,
      dataKeyEnc: CANDIDATE_OWN,
      shreddedAt: KEEP_HIDDEN,
      filedDocumentId: KEEP_HIDDEN,
      createdAt: KEEP_HIDDEN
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
