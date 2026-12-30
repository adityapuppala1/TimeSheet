/**
 * HRMS phase 6, Task 1: the offboarding contract (spec 3.8, section 7; plan 6 D2-D6, D10, D12) and the API seams that
 * are pure enough to pin here (the notice days, who sees an exit, the omit list and the re-key registry).
 *
 * The schemas are what the web (before sending) and the API (again, after `validate()`, which discards its parse)
 * validate with. Every refusal message is FIXED text that never quotes the input: a resignation reason, an interview
 * answer and a request reason are HR free text (D5, D6), and an echo would carry them into toasts and logs.
 *
 * THE DAY WINDOWS ARE THE API's (D17): the schemas have no clock (the web never reads the browser's for a rule), so
 * they check that a day is a real YYYY-MM-DD day, and the shared window helpers (hrExitLastDayInWindow,
 * hrExitSubmittedOnInWindow) answer the window against the SERVER's today that the API hands them. A day outside the
 * window gets the same fixed message as a malformed one. All data here is invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  HR_EXIT_INTERVIEW_QUESTIONS,
  HR_EXIT_INTERVIEW_REASONS,
  HR_EXIT_MAX_DAYS_AHEAD,
  HR_EXIT_RECORD_MAX_DAYS_BACK,
  HR_EXIT_STATUS_LABELS,
  HR_EXIT_TYPE_LABELS,
  HR_HIDDEN_CHARACTERS_MESSAGE,
  HR_RETENTION_BLOCKER_TEXT,
  HR_RETENTION_DEFAULT_YEARS,
  HR_RETENTION_HOLD_LABELS,
  HR_UNKNOWN_KEY_MESSAGE,
  hrExitAcceptSchema,
  hrExitInitiateRequestSchema,
  hrExitInitiateTypes,
  hrExitInterviewSchema,
  hrExitLastDayInWindow,
  hrExitLastDayRequestSchema,
  hrExitReasonOnlySchema,
  hrExitRecordSchema,
  hrExitStatuses,
  hrExitSubmittedOnInWindow,
  hrExitTypes,
  hrPreJoinerEraseSchema,
  hrProbationTerminationRequestSchema,
  hrResignSchema,
  hrRetentionEraseRequestSchema,
  hrRetentionHoldReasons,
  hrRetentionHoldSchema,
  permissions
} from "@timesheet/shared";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";
import { HR_CIPHER_COLUMNS } from "../../src/services/hr-rekey.service.js";
import { hrExitAudience, hrExitNoticeDays } from "../../src/services/hr-offboarding/exit-access.js";
import { hrmsSettingsInputSchema } from "../../src/services/hrms-settings.service.js";

const MARKER = "Zq-exit-marker-91";
const ZWSP = "​";

/** The issue messages of a failed parse (the schema must refuse). */
function issuesOf(schema: { safeParse(v: unknown): { success: boolean; error?: { issues: { message: string; path: PropertyKey[] }[] } } }, value: unknown) {
  const result = schema.safeParse(value);
  expect(result.success, `expected a refusal for ${JSON.stringify(value)}`).toBe(false);
  return result.error!.issues;
}
const messagesOf = (schema: Parameters<typeof issuesOf>[0], value: unknown) => issuesOf(schema, value).map((i) => i.message);

const DAY_MESSAGE = "Choose a last working day from today to a year ahead.";
const SUBMITTED_MESSAGE = "Choose the day they handed in their notice, up to 30 days ago.";
const REASON_MESSAGE = "Give a reason of 3 to 500 characters.";
const ANSWER_MESSAGE = "Answer every question.";

const INTERVIEW = { mainReason: "CAREER_GROWTH", wentWell: "The team was kind.", improve: null, managerSupport: 4, wouldReturn: "MAYBE" } as const;

describe("the lists and labels (D2, D6, D10)", () => {
  it("exit types, statuses, initiate types, interview reasons and hold reasons are the plan's, in order, each labelled", () => {
    expect([...hrExitTypes]).toEqual(["RESIGNATION", "TERMINATION", "PROBATION_TERMINATION", "END_OF_CONTRACT", "OTHER"]);
    expect([...hrExitInitiateTypes]).toEqual(["TERMINATION", "END_OF_CONTRACT", "OTHER"]);
    expect([...hrExitStatuses]).toEqual(["SUBMITTED", "ACCEPTED", "WITHDRAWN", "COMPLETED"]);
    expect(HR_EXIT_TYPE_LABELS).toEqual({
      RESIGNATION: "Resignation",
      TERMINATION: "Termination",
      PROBATION_TERMINATION: "Ended during probation",
      END_OF_CONTRACT: "End of contract",
      OTHER: "Other exit"
    });
    expect(HR_EXIT_STATUS_LABELS).toEqual({ SUBMITTED: "Waiting for acceptance", ACCEPTED: "Accepted", WITHDRAWN: "Withdrawn", COMPLETED: "Left" });
    // D6: no health option (that would be health data).
    expect([...HR_EXIT_INTERVIEW_REASONS]).toEqual(["CAREER_GROWTH", "PAY", "MANAGER", "WORK_LIFE_BALANCE", "RELOCATION", "FURTHER_STUDIES", "PERSONAL", "OTHER"]);
    expect(HR_EXIT_INTERVIEW_REASONS.some((r) => /health|medical|sick/i.test(r))).toBe(false);
    expect(HR_EXIT_INTERVIEW_QUESTIONS.map((q) => q.key)).toEqual(["mainReason", "wentWell", "improve", "managerSupport", "wouldReturn"]);
    expect(HR_EXIT_INTERVIEW_QUESTIONS[0].label).toBe("What is the main reason you're leaving?");
    expect([...hrRetentionHoldReasons]).toEqual(["LEGAL_CLAIM", "INVESTIGATION", "STATUTORY", "OTHER"]);
    expect(Object.keys(HR_RETENTION_HOLD_LABELS).sort()).toEqual([...hrRetentionHoldReasons].sort());
    expect(Object.keys(HR_RETENTION_BLOCKER_TEXT).sort()).toEqual(["ACTIVE", "CHAT_HELD", "HELD", "OPEN_CLAIM", "OPEN_EXIT", "OPEN_RUN", "PENDING_REQUEST"]);
    expect(HR_EXIT_MAX_DAYS_AHEAD).toBe(365);
    expect(HR_EXIT_RECORD_MAX_DAYS_BACK).toBe(30);
    expect(HR_RETENTION_DEFAULT_YEARS).toBe(8);
  });
});

describe("the schemas", () => {
  it("hrResignSchema is strict and refuses 2027-02-30, a day past a year ahead, and a 1001-character reason", () => {
    expect(hrResignSchema.parse({ proposedLastDay: "2027-02-14", reason: "  Moving to Pune.  " })).toEqual({ proposedLastDay: "2027-02-14", reason: "Moving to Pune." });
    // Blank and absent reasons are null, never "".
    expect(hrResignSchema.parse({ proposedLastDay: "2027-02-14", reason: "   " })).toEqual({ proposedLastDay: "2027-02-14", reason: null });
    expect(hrResignSchema.parse({ proposedLastDay: "2027-02-14" })).toEqual({ proposedLastDay: "2027-02-14", reason: null });

    expect(messagesOf(hrResignSchema, { proposedLastDay: "2027-02-30", reason: null })).toEqual([DAY_MESSAGE]);
    expect(messagesOf(hrResignSchema, { proposedLastDay: "14/02/2027", reason: null })).toEqual([DAY_MESSAGE]);
    expect(messagesOf(hrResignSchema, { proposedLastDay: "2027-02-14", reason: "x".repeat(1001) })).toEqual(["Keep this to 1000 characters or fewer."]);
    expect(hrResignSchema.safeParse({ proposedLastDay: "2027-02-14", reason: "x".repeat(1000) }).success).toBe(true);
    expect(messagesOf(hrResignSchema, { proposedLastDay: "2027-02-14", reason: null, userId: "someone-else" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);

    // The window is the API's, against the server's today (D17): from today to today + 365.
    const today = "2026-12-15";
    expect(hrExitLastDayInWindow("2026-12-15", today)).toBe(true);
    expect(hrExitLastDayInWindow("2027-12-15", today)).toBe(true);
    expect(hrExitLastDayInWindow("2027-12-16", today)).toBe(false);
    expect(hrExitLastDayInWindow("2026-12-14", today)).toBe(false);
    expect(hrExitLastDayInWindow("2027-02-30", today)).toBe(false);
    // Across a leap day: 2028-02-29 + 365 days is 2029-02-28.
    expect(hrExitLastDayInWindow("2029-02-28", "2028-02-29")).toBe(true);
    expect(hrExitLastDayInWindow("2029-03-01", "2028-02-29")).toBe(false);
  });

  it("hrExitRecordSchema refuses a submittedOn more than 30 days back", () => {
    const body = { submittedOn: "2026-12-01", proposedLastDay: "2027-01-31", reason: null };
    expect(hrExitRecordSchema.parse(body)).toEqual(body);
    expect(messagesOf(hrExitRecordSchema, { ...body, submittedOn: "2026-11-31" })).toEqual([SUBMITTED_MESSAGE]);
    const today = "2026-12-15";
    expect(hrExitSubmittedOnInWindow("2026-11-15", today)).toBe(true);
    expect(hrExitSubmittedOnInWindow("2026-12-15", today)).toBe(true);
    expect(hrExitSubmittedOnInWindow("2026-11-14", today)).toBe(false);
    // Never a day in the future: a letter is handed in on or before today.
    expect(hrExitSubmittedOnInWindow("2026-12-16", today)).toBe(false);
  });

  it("hrExitAcceptSchema: the last day, withoutManager false and rehireEligible null by default; strict", () => {
    expect(hrExitAcceptSchema.parse({ lastWorkingDate: "2027-02-14" })).toEqual({ lastWorkingDate: "2027-02-14", withoutManager: false, rehireEligible: null });
    expect(hrExitAcceptSchema.parse({ lastWorkingDate: "2027-02-14", withoutManager: true, rehireEligible: false })).toEqual({
      lastWorkingDate: "2027-02-14",
      withoutManager: true,
      rehireEligible: false
    });
    expect(hrExitAcceptSchema.safeParse({ lastWorkingDate: "2027-02-14", withoutManager: "yes" }).success).toBe(false);
    expect(messagesOf(hrExitAcceptSchema, { lastWorkingDate: "2027-02-14", managerAccepted: true })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("hrExitInterviewSchema needs all five answers, refuses a health reason key, a rating of 6 and 2001 characters", () => {
    expect(hrExitInterviewSchema.parse(INTERVIEW)).toEqual(INTERVIEW);
    // The two texts may be absent or blank (null).
    expect(hrExitInterviewSchema.parse({ ...INTERVIEW, wentWell: "  ", improve: undefined })).toEqual({ ...INTERVIEW, wentWell: null, improve: null });
    for (const key of ["mainReason", "managerSupport", "wouldReturn"] as const) {
      const rest: Partial<typeof INTERVIEW> = { ...INTERVIEW };
      delete rest[key];
      expect(messagesOf(hrExitInterviewSchema, rest), key).toEqual([ANSWER_MESSAGE]);
    }
    expect(messagesOf(hrExitInterviewSchema, { ...INTERVIEW, mainReason: "HEALTH" })).toEqual([ANSWER_MESSAGE]);
    expect(messagesOf(hrExitInterviewSchema, { ...INTERVIEW, health: "back pain" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    expect(messagesOf(hrExitInterviewSchema, { ...INTERVIEW, managerSupport: 6 })).toEqual([ANSWER_MESSAGE]);
    expect(messagesOf(hrExitInterviewSchema, { ...INTERVIEW, managerSupport: 2.5 })).toEqual([ANSWER_MESSAGE]);
    expect(messagesOf(hrExitInterviewSchema, { ...INTERVIEW, managerSupport: "4" })).toEqual([ANSWER_MESSAGE]);
    expect(messagesOf(hrExitInterviewSchema, { ...INTERVIEW, wouldReturn: "PERHAPS" })).toEqual([ANSWER_MESSAGE]);
    expect(messagesOf(hrExitInterviewSchema, { ...INTERVIEW, improve: "y".repeat(2001) })).toEqual(["Keep this to 2000 characters or fewer."]);
    expect(hrExitInterviewSchema.safeParse({ ...INTERVIEW, improve: "y".repeat(2000) }).success).toBe(true);
  });

  it("hrExitInitiateRequestSchema refuses RESIGNATION and PROBATION_TERMINATION as a type", () => {
    const body = { type: "TERMINATION", lastWorkingDate: "2027-01-14", rehireEligible: false, reason: "Repeated policy breaches." };
    expect(hrExitInitiateRequestSchema.parse(body)).toEqual(body);
    expect(hrExitInitiateRequestSchema.parse({ ...body, type: "END_OF_CONTRACT", rehireEligible: undefined })).toMatchObject({ rehireEligible: null });
    for (const type of ["RESIGNATION", "PROBATION_TERMINATION", "termination", "", 3]) {
      expect(messagesOf(hrExitInitiateRequestSchema, { ...body, type }), String(type)).toEqual(["Choose a type of exit."]);
    }
    for (const reason of ["no", "x".repeat(501), "   ", undefined]) {
      expect(messagesOf(hrExitInitiateRequestSchema, { ...body, reason })).toEqual([REASON_MESSAGE]);
    }
    expect(messagesOf(hrExitInitiateRequestSchema, { ...body, subjectUserId: "kiran" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    // The other request bodies share the same day and reason rules.
    expect(hrProbationTerminationRequestSchema.parse({ lastWorkingDate: "2027-01-14", reason: "Did not meet the role." })).toEqual({
      lastWorkingDate: "2027-01-14",
      rehireEligible: null,
      reason: "Did not meet the role."
    });
    expect(messagesOf(hrProbationTerminationRequestSchema, { lastWorkingDate: "2027-01-14", reason: "Fine.", type: "TERMINATION" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    expect(hrExitLastDayRequestSchema.parse({ lastWorkingDate: "2027-01-31", reason: "Handover needs two more weeks." })).toEqual({
      lastWorkingDate: "2027-01-31",
      reason: "Handover needs two more weeks."
    });
    expect(messagesOf(hrExitLastDayRequestSchema, { lastWorkingDate: "2027-13-01", reason: "Handover." })).toEqual([DAY_MESSAGE]);
    expect(hrExitReasonOnlySchema.parse({ reason: " Inputs checked. " })).toEqual({ reason: "Inputs checked." });
    expect(messagesOf(hrExitReasonOnlySchema, { reason: "ok" })).toEqual([REASON_MESSAGE]);
  });

  it("the retention bodies: a hold reason code and an optional day; an erase needs a preview hash; a candidate erase needs ERASE", () => {
    expect(hrRetentionHoldSchema.parse({ reason: "LEGAL_CLAIM" })).toEqual({ reason: "LEGAL_CLAIM", until: null });
    expect(hrRetentionHoldSchema.parse({ reason: "STATUTORY", until: "2030-03-31" })).toEqual({ reason: "STATUTORY", until: "2030-03-31" });
    expect(messagesOf(hrRetentionHoldSchema, { reason: "Asha's lawyer called" })).toEqual(["Choose a reason for the hold."]);
    expect(messagesOf(hrRetentionHoldSchema, { reason: "OTHER", note: "free text" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    const hash = "a".repeat(64);
    expect(hrRetentionEraseRequestSchema.parse({ previewHash: hash, reason: "Past the retention date." })).toEqual({ previewHash: hash, reason: "Past the retention date." });
    for (const previewHash of ["A".repeat(64), "a".repeat(63), "", undefined]) {
      expect(messagesOf(hrRetentionEraseRequestSchema, { previewHash, reason: "Past the retention date." })).toEqual(["Preview again before erasing."]);
    }
    expect(hrPreJoinerEraseSchema.parse({ previewHash: hash, confirm: "ERASE" })).toEqual({ previewHash: hash, confirm: "ERASE" });
    for (const confirm of ["erase", "ERASE ", "yes", undefined]) {
      expect(messagesOf(hrPreJoinerEraseSchema, { previewHash: hash, confirm })).toEqual(["Type ERASE to confirm."]);
    }
  });

  it("refuses hidden formatting in every text field; no issue message contains the input it refused", () => {
    const hidden = `Moving on ${ZWSP}${MARKER}`;
    const cases: [Parameters<typeof issuesOf>[0], Record<string, unknown>][] = [
      [hrResignSchema, { proposedLastDay: "2027-02-14", reason: hidden }],
      [hrExitRecordSchema, { submittedOn: "2026-12-01", proposedLastDay: "2027-02-14", reason: hidden }],
      [hrExitInterviewSchema, { ...INTERVIEW, wentWell: hidden }],
      [hrExitInterviewSchema, { ...INTERVIEW, improve: hidden }],
      [hrExitInitiateRequestSchema, { type: "OTHER", lastWorkingDate: "2027-01-14", reason: hidden }],
      [hrProbationTerminationRequestSchema, { lastWorkingDate: "2027-01-14", reason: hidden }],
      [hrExitLastDayRequestSchema, { lastWorkingDate: "2027-01-14", reason: hidden }],
      [hrExitReasonOnlySchema, { reason: hidden }],
      [hrRetentionEraseRequestSchema, { previewHash: "b".repeat(64), reason: hidden }]
    ];
    for (const [schema, body] of cases) expect(messagesOf(schema, body)).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);

    // Every kind of refusal, with the marker in the refused value: no message quotes it.
    const refusals: [Parameters<typeof issuesOf>[0], Record<string, unknown>][] = [
      ...cases,
      [hrResignSchema, { proposedLastDay: MARKER }],
      [hrResignSchema, { proposedLastDay: "2027-02-14", reason: MARKER.repeat(100) }],
      [hrResignSchema, { proposedLastDay: "2027-02-14", [MARKER]: 1 }],
      [hrExitRecordSchema, { submittedOn: MARKER, proposedLastDay: "2027-02-14" }],
      [hrExitInterviewSchema, { ...INTERVIEW, mainReason: MARKER }],
      [hrExitInterviewSchema, { ...INTERVIEW, wouldReturn: MARKER }],
      [hrExitInitiateRequestSchema, { type: MARKER, lastWorkingDate: "2027-01-14", reason: "Fine reason." }],
      [hrRetentionHoldSchema, { reason: MARKER }],
      [hrRetentionHoldSchema, { reason: "OTHER", until: MARKER }],
      [hrPreJoinerEraseSchema, { previewHash: MARKER, confirm: MARKER }]
    ];
    for (const [schema, body] of refusals) {
      for (const issue of issuesOf(schema, body)) {
        expect(issue.message).not.toContain(MARKER);
        expect(issue.message).not.toContain("Moving on");
      }
    }
  });

  it("hrmsSettings: hrRecordRetentionYears defaults to 8 and refuses 0, 51 and 8.5", () => {
    const base = {
      enabled: false,
      documentsEnabled: false,
      onboardingEnabled: false,
      offboardingEnabled: false,
      payrollEnabled: false,
      noticeDaysByType: {},
      probationReviewCheckpoints: [30, 60, 90],
      includeBankInPayrollExport: false,
      checkerFallbackToSuperAdmin: false
    };
    // The column's default is 8 (a fresh row, and the view of a row that predates the column, read 8:
    // hrms-settings.test.ts pins the view). Prisma 7's runtime DMMF carries name, kind and type only, so the
    // default is read from schema.prisma.
    const settingsModel = Prisma.dmmf.datamodel.models.find((m) => m.name === "HrmsSettings")!;
    expect(settingsModel.fields.find((f) => f.name === "hrRecordRetentionYears")).toMatchObject({ kind: "scalar", type: "Int" });
    const schemaPath = path.resolve(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)));
    expect(readFileSync(schemaPath, "utf8")).toMatch(/\n\s*hrRecordRetentionYears\s+Int\s+@default\(8\)/);
    // Optional on a save: an older client that does not send it keeps the stored value (the service, not the schema).
    expect("hrRecordRetentionYears" in hrmsSettingsInputSchema.parse(base)).toBe(false);
    expect(hrmsSettingsInputSchema.parse({ ...base, hrRecordRetentionYears: 12 })).toMatchObject({ hrRecordRetentionYears: 12 });
    for (const years of [1, 50]) expect(hrmsSettingsInputSchema.safeParse({ ...base, hrRecordRetentionYears: years }).success).toBe(true);
    for (const years of [0, 51, 8.5, "8", null]) {
      const result = hrmsSettingsInputSchema.safeParse({ ...base, hrRecordRetentionYears: years });
      expect(result.success, String(years)).toBe(false);
      expect(result.error!.issues.map((i) => i.message)).toEqual(["Enter a retention of 1 to 50 whole years."]);
    }
  });

  it("TENANT_CLIENT_OMIT omits HrExit.reasonEnc and interviewEnc; hr-rekey registers both", () => {
    expect(TENANT_CLIENT_OMIT.hrExit).toEqual({ reasonEnc: true, interviewEnc: true });
    for (const column of ["reasonEnc", "interviewEnc"]) {
      const entry = HR_CIPHER_COLUMNS.find((c) => c.table === "HrExit" && c.column === column);
      expect(entry, column).toMatchObject({ idColumn: "id", aadEntity: "HrExit", kind: "field" });
    }
    expect(HR_CIPHER_COLUMNS.find((c) => c.column === "reasonEnc")!.aadField).toBe("reason");
    expect(HR_CIPHER_COLUMNS.find((c) => c.column === "interviewEnc")!.aadField).toBe("interview");
  });
});

describe("the exit-access seams (D3, D5)", () => {
  it("hrExitNoticeDays: the profile override beats the type rule; no rule is null", () => {
    const byType = { FULL_TIME: 60, CONTRACT: 15 };
    expect(hrExitNoticeDays(90, byType, "FULL_TIME")).toBe(90);
    // An override of 0 is a rule (no notice), not "no override".
    expect(hrExitNoticeDays(0, byType, "FULL_TIME")).toBe(0);
    expect(hrExitNoticeDays(null, byType, "FULL_TIME")).toBe(60);
    expect(hrExitNoticeDays(null, byType, "CONTRACT")).toBe(15);
    expect(hrExitNoticeDays(null, byType, "INTERN")).toBeNull();
    expect(hrExitNoticeDays(null, byType, null)).toBeNull();
    expect(hrExitNoticeDays(null, {}, "FULL_TIME")).toBeNull();
    // A prototype key is never a rule.
    expect(hrExitNoticeDays(null, byType, "toString")).toBeNull();
  });

  it("hrExitAudience: the subject gets 'subject' even holding hr:view; the current active manager 'manager'; a former manager null", () => {
    const hr = (id: string) => ({ id, role: "HR", permissions: [permissions.HR_VIEW, permissions.HR_MANAGE] });
    const plain = (id: string) => ({ id, role: "EMPLOYEE", permissions: [] as string[] });
    const exit = { userId: "asha" };
    const subject = { managerId: "ravi", managerActive: true };
    expect(hrExitAudience(hr("ASHA"), exit, subject)).toBe("subject");
    expect(hrExitAudience(plain("asha"), exit, subject)).toBe("subject");
    expect(hrExitAudience(hr("meera"), exit, subject)).toBe("hr");
    expect(hrExitAudience(plain("Ravi"), exit, subject)).toBe("manager");
    // A manager who also holds hr:view reads as HR (more, never less).
    expect(hrExitAudience(hr("ravi"), exit, subject)).toBe("hr");
    // A former manager (the subject's managerId moved on), an inactive manager, a peer and an ADMIN without hr:*: nothing.
    expect(hrExitAudience(plain("ravi"), exit, { managerId: "kiran", managerActive: true })).toBeNull();
    expect(hrExitAudience(plain("ravi"), exit, { managerId: "ravi", managerActive: false })).toBeNull();
    expect(hrExitAudience(plain("kiran"), exit, subject)).toBeNull();
    expect(hrExitAudience({ id: "admin", role: "ADMIN", permissions: ["user:manage", "audit:view"] }, exit, subject)).toBeNull();
    expect(hrExitAudience(plain("ravi"), exit, { managerId: null, managerActive: false })).toBeNull();
  });
});
