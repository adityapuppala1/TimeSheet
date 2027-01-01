/**
 * HRMS phase 6, Task 1: the subject inventory (plan 6, "One subject inventory"; D11, D12).
 *
 * hr-retention/subject-inventory.ts classifies every HR column about a person: what the anonymiser does to it (D11)
 * and which Download my data edition carries it (D12). These tests read the models from the generated client's DMMF,
 * so a new column on an HR model fails here until someone decides its erase action and its export, and neither the
 * anonymiser (Task 5) nor the export (Task 6) can silently miss it.
 */
import { readFileSync } from "node:fs";
import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  HR_INVENTORY_NON_SUBJECT_MODELS,
  HR_SUBJECT_INVENTORY,
  type HrInventoryColumn
} from "../../src/services/hr-retention/subject-inventory.js";

const models = Prisma.dmmf.datamodel.models;
/** Scalar (non-relation) columns of a model, by the generated client. */
const columnsOf = (model: string) =>
  models
    .find((m) => m.name === model)!
    .fields.filter((f) => f.kind !== "object")
    .map((f) => f.name);

const entry = (model: string, column: string): HrInventoryColumn | undefined => HR_SUBJECT_INVENTORY.find((c) => c.model === model && c.column === column);

/** Every HR model: Hr* (HrmsSettings included) and EmployeeProfile. */
const HR_MODELS = models.filter((m) => m.name.startsWith("Hr") || m.name === "EmployeeProfile").map((m) => m.name);

describe("HR_SUBJECT_INVENTORY", () => {
  it("classifies every column of every Hr* model, EmployeeProfile, and User.dateOfBirth/gender (Prisma DMMF): a new column fails until classified", () => {
    // The phase 6 models are there (the generated client is current).
    expect(HR_MODELS).toEqual(expect.arrayContaining(["HrExit", "HrRetentionCase", "EmployeeProfile", "HrProbationReview"]));
    for (const model of HR_MODELS) {
      if ((HR_INVENTORY_NON_SUBJECT_MODELS as readonly string[]).includes(model)) {
        // A model about no one has no inventory entry at all.
        expect(HR_SUBJECT_INVENTORY.filter((c) => c.model === model), model).toEqual([]);
        continue;
      }
      const classified = HR_SUBJECT_INVENTORY.filter((c) => c.model === model).map((c) => c.column);
      expect([...classified].sort(), `${model}: every column classified, and only real ones`).toEqual(columnsOf(model).sort());
    }
    // The HR personal fields kept on User (C9).
    expect(HR_SUBJECT_INVENTORY.filter((c) => c.model === "User").map((c) => c.column).sort()).toEqual(["dateOfBirth", "gender"]);
    for (const column of ["dateOfBirth", "gender"]) expect(entry("User", column)).toMatchObject({ erase: "null", retention: "record" });
    // The non-subject list names only real models, each holding no person's data.
    for (const model of HR_INVENTORY_NON_SUBJECT_MODELS) expect(HR_MODELS).toContain(model);
    expect([...HR_INVENTORY_NON_SUBJECT_MODELS].sort()).toEqual(
      // Gap fix D1 (Lane D): the storage meter's lock row and the in-flight reservations. Gap fix A3 (Lane A): the rate-limit counters.
      // Programme phase 1: the organisation, number series and approval chains (settings; they name staff by id only).
      // Phase 2: planned headcount per department and the POS/REQ counters.
      // Phase 6: the settings, the cycle itself, and which reminder went out on which day (ids only).
      ["HrChecklistTemplate", "HrChecklistTemplateTask", "HrCompanyPolicy", "HrCompanyPolicyVersion", "HrDocumentType", "HrmsSettings", "HrStorageMeter", "HrStorageReservation", "HrRateLimitCounter", "HrDepartment", "HrDesignation", "HrGrade", "HrOrgText", "HrNumberSeries", "HrApprovalChain", "HrHeadcountPlan", "HrCodeCounter", "HrHiringSettings", "HrCandidateNotice", "HrPerfSettings", "HrPerfCycle", "HrPerfReminder", "HrInterviewOfferSettings",
        // Phase 7: settings, policy texts, batches, last openings; and the private reports, which keep their own clock and are in no export.
        "HrHelpdeskSettings", "HrCaseSeen", "HrExpenseSettings", "HrExpenseBatch", "HrExpenseBatchClaim", "HrPolicySection", "HrPolicyText", "HrPrivateSettings", "HrCommitteeMember", "HrCommitteeChange", "HrPrivateCase", "HrPrivateCaseEvent", "HrPrivateCaseReader", "HrPrivateCaseFile", "HrPrivateCaseAccess",
        // Phase 5: settings, whether a model reads images, and equipment. Who had it is in HrAssetIssue and HrAssetEvent.
        "HrJoiningSettings", "HrImageModelCheck", "HrAssetSettings", "HrAssetType", "HrAsset",
        // Phase 8: settings, and a pay review itself (its lines are in the inventory). Phase 9: which reminder went out on which day.
        "HrExitSettings", "HrPaySettings", "HrPayRound", "HrInsightReminder",
        // Announcements, surveys and training: settings, what HR wrote, and the rules. An anonymous answer is about nobody: no column says whose it is.
        "HrModuleSettings", "HrAnnouncement", "HrSurvey", "HrSurveyAnswer", "HrTrainingCourse", "HrTrainingSession", "HrTrainingRule",
        // Benefits: the plans, their costs, the windows, and which month an insurer file was closed for.
        "HrBenefitPlan", "HrBenefitCost", "HrBenefitWindow", "HrBenefitInsurerFile",
        // Learning courses: what HR wrote, its files and the rules. Whose progress it is sits in five models of their own.
        "HrLearningCourse", "HrLearningSection", "HrLearningLesson", "HrLearningFile", "HrLearningFilePart", "HrLearningPackage", "HrLearningQuestion", "HrLearningQuizQuestion",
        "HrLearningPath", "HrLearningPathCourse", "HrLearningPathRule", "HrLearningDraft",
        // Pictures, videos and hashtags beside what HR wrote. Whom a text names is classified: HrTextMention.
        "HrMediaItem", "HrTextTag",
        // Salary and tax: who works with it, and the runs with the company's own totals. What a bonus year says about a person goes with their line (eraseSalaryTx).
        "HrSalarySettings", "HrSalaryRun", "HrSalaryFile", "HrSalaryBonusYear",
        // Outside services: the keys of a connected one, and the calls still to make.
        "HrServiceConnection", "HrServiceTask"].sort()
    );
    // One entry per column.
    const keys = HR_SUBJECT_INVENTORY.map((c) => `${c.model}.${c.column}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Object.isFrozen(HR_SUBJECT_INVENTORY)).toBe(true);
  });

  it("every *Enc and *Idx column erases as crypto_shred, null or delete_row, never keep", () => {
    const cipher = HR_SUBJECT_INVENTORY.filter((c) => /(Enc|Idx)$/.test(c.column));
    expect(cipher.map((c) => `${c.model}.${c.column}`)).toEqual(
      expect.arrayContaining(["EmployeeProfile.panEnc", "EmployeeProfile.bankAccountIdx", "HrChangeRequest.payloadEnc", "HrDocument.dataKeyEnc", "HrExit.reasonEnc", "HrExit.interviewEnc"])
    );
    // The budget of a requisition is about an opening, not about anybody (phase 4 D16): it goes with no person.
    const ABOUT_NOBODY = "HrRequisition.budgetEnc";
    // "candidate_rule": erased with the candidate (hr-hiring/candidates.service.ts), not with a member of staff.
    for (const c of cipher.filter((x) => `${x.model}.${x.column}` !== ABOUT_NOBODY)) expect(["crypto_shred", "null", "delete_row", "candidate_rule"], `${c.model}.${c.column}`).toContain(c.erase);
    // Ciphertext is never exported: the views mask from the *Last4 copies (D12).
    for (const c of cipher) expect([c.exportSelf, c.exportHr], `${c.model}.${c.column}`).toEqual([false, false]);
  });

  it("no exportSelf column is an interview, a review text, a request reason or a checklist note (D12)", () => {
    const self = HR_SUBJECT_INVENTORY.filter((c) => c.exportSelf).map((c) => `${c.model}.${c.column}`);
    for (const forbidden of [
      "HrExit.interviewEnc",
      "HrExit.interviewAt",
      "HrExit.interviewById",
      "HrExit.rehireEligible",
      "HrChangeRequest.reason",
      "HrChangeRequest.decisionNote",
      "HrChecklistTask.note",
      "HrChecklistRun.cancelReason"
    ]) {
      expect(self, forbidden).not.toContain(forbidden);
    }
    // Plan 5 D4: the subject never sees a probation review, any column of it.
    expect(self.filter((k) => k.startsWith("HrProbationReview."))).toEqual([]);
    // The HR edition carries them (D12: reviews, the interview, notes and reasons).
    for (const column of ["strengths", "improvements", "rating", "recommendation", "reviewerId"]) expect(entry("HrProbationReview", column)?.exportHr, column).toBe(true);
    for (const key of ["HrExit.interviewEnc"]) expect(self).not.toContain(key);
    expect(entry("HrChangeRequest", "reason")?.exportHr).toBe(true);
    expect(entry("HrChecklistTask", "note")?.exportHr).toBe(true);
    // The subject sees their own resignation reason (D5).
    expect(entry("HrExit", "reasonEnc")).toMatchObject({ erase: "null" });
    // Everything the self edition carries, the HR edition carries too.
    for (const c of HR_SUBJECT_INVENTORY.filter((x) => x.exportSelf)) expect(c.exportHr, `${c.model}.${c.column}`).toBe(true);
  });

  it("what belongs to a candidate is never exported with a member of staff, and erasing the candidate clears all of it", () => {
    const own = HR_SUBJECT_INVENTORY.filter((c) => c.erase === "candidate_rule");
    for (const c of own) expect([c.exportSelf, c.exportHr], `${c.model}.${c.column}`).toEqual([false, false]);
    const service = readFileSync(new URL("../../src/services/hr-hiring/candidates.service.ts", import.meta.url), "utf8");
    const erased = service.split("const ERASED_APPLICATION = {")[1].split("}")[0];
    for (const c of own.filter((x) => x.model === "HrApplication")) expect(erased, c.column).toContain(`${c.column}: `);
  });

  it("the erase actions are D11's", () => {
    // EmployeeProfile: the row is deleted, which clears every column at once (previousWorkEmail and workEmailChangedAt included).
    for (const column of columnsOf("EmployeeProfile")) expect(entry("EmployeeProfile", column)?.erase, column).toBe("delete_row");
    expect(entry("HrDocument", "dataKeyEnc")).toMatchObject({ erase: "crypto_shred", retention: "document_type" });
    expect(entry("HrDocument", "fileName")?.erase).toBe("replace_text");
    expect(entry("HrDocument", "rejectReason")?.erase).toBe("null");
    for (const column of ["reasonEnc", "interviewEnc", "rehireEligible"]) expect(entry("HrExit", column)?.erase, column).toBe("null");
    for (const column of ["type", "status", "lastWorkingDate", "submittedOn"]) expect(entry("HrExit", column)?.erase, column).toBe("keep");
    expect(entry("HrChecklistTask", "note")).toMatchObject({ erase: "null", subject: "via_run" });
    expect(entry("HrChecklistRun", "cancelReason")?.erase).toBe("null");
    for (const column of ["strengths", "improvements", "rating", "recommendation"]) expect(entry("HrProbationReview", column)?.erase, column).toBe("null");
    expect(entry("HrChangeRequest", "reason")?.erase).toBe("replace_text");
    for (const column of ["decisionNote", "beforeEnc", "beforeMasked", "afterMasked", "matchIdx"]) expect(entry("HrChangeRequest", column)?.erase, column).toBe("null");
    expect(entry("HrChangeRequest", "payloadEnc")?.erase).toBe("crypto_shred");
    expect(entry("HrPreJoiner", "name")).toMatchObject({ erase: "replace_text", retention: "pre_joiner" });
    for (const column of ["personalEmail", "phone", "designation", "department"]) expect(entry("HrPreJoiner", column)?.erase, column).toBe("null");
    expect(entry("HrPolicyAcknowledgement", "ipAddress")?.erase).toBe("null");
    expect(entry("AuditLog", "metadata")?.erase).toBe("remove_audit_keys");
    // Only documents follow their type's period; only the pre-joiner follows the candidate rule.
    expect(new Set(HR_SUBJECT_INVENTORY.filter((c) => c.retention === "document_type").map((c) => c.model))).toEqual(new Set(["HrDocument"]));
    expect(new Set(HR_SUBJECT_INVENTORY.filter((c) => c.retention === "pre_joiner").map((c) => c.model))).toEqual(new Set(["HrPreJoiner"]));
  });
});
