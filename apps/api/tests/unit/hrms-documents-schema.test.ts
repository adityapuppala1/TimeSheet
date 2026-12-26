/**
 * HRMS phase 3a, Task 1: the shared documents contract (`@timesheet/shared` hrms-documents.ts).
 *
 * The shared package has no test runner, so the API tier pins it: the web validates with these same
 * schemas before sending and the API parses with them again (validate() discards its parse), so a rule
 * that drifts here drifts in both.
 *
 * Every refusal message is FIXED text that never quotes the input: a type name, a date or a reason
 * echoed back would carry whatever a user typed (an ID number, a diagnosis) into toasts, logs and
 * audit rows. All data here is invented.
 */
import { describe, expect, it } from "vitest";
import {
  HR_DOCUMENT_CATEGORY_LABELS,
  HR_DOCUMENT_EXTENSIONS,
  HR_DOCUMENT_MAX_BYTES,
  HR_DOCUMENT_REASON_MAX,
  HR_DOCUMENT_REASON_MIN,
  HR_DOCUMENT_RETENTION_DEFAULT_YEARS,
  HR_DOCUMENT_STATUS_LABELS,
  hrDocumentCategories,
  hrDocumentMimes,
  hrDocumentReasonSchema,
  hrDocumentStatuses,
  hrDocumentTypeEditableCategories,
  hrDocumentTypeInputSchema,
  hrDocumentReplaceFieldsSchema,
  hrDocumentUploadFieldsSchema,
  isHealthHrDocumentType,
  isRestrictedHrDocumentType
} from "@timesheet/shared";

const TYPE_ID = "3f2b8c1e-6d4a-4f7b-9c2e-1a5d7e9f0b3c";

const VALID_TYPE = {
  name: "  Visa copy  ",
  category: "IDENTITY",
  description: "  A copy of the work visa.  ",
  uploadNotice: "   ",
  employeeCanUpload: true,
  requiresVerification: true,
  hasExpiry: true,
  maskedCopyOnly: false,
  allowSeveral: false,
  sensitive: true,
  retentionYearsAfterExit: 8
};

function refused(schema: { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } }, input: unknown) {
  const result = schema.safeParse(input);
  expect(result.success, JSON.stringify(input)).toBe(false);
  return result.error?.issues ?? [];
}

describe("the shared lists", () => {
  it("label every category and status, and the editor offers every category but POLICY_ACK", () => {
    expect([...hrDocumentCategories]).toEqual(["IDENTITY", "ADDRESS", "EDUCATION", "EMPLOYMENT", "MEDICAL", "POLICY_ACK", "OTHER"]);
    expect(Object.keys(HR_DOCUMENT_CATEGORY_LABELS).sort()).toEqual([...hrDocumentCategories].sort());
    expect([...hrDocumentTypeEditableCategories]).toEqual(hrDocumentCategories.filter((c) => c !== "POLICY_ACK"));
    expect([...hrDocumentStatuses]).toEqual(["PENDING", "VERIFIED", "REJECTED", "NOT_REQUIRED"]);
    expect(HR_DOCUMENT_STATUS_LABELS).toEqual({ PENDING: "Waiting for HR", VERIFIED: "Verified", REJECTED: "Not accepted", NOT_REQUIRED: "On file" });
    expect([...hrDocumentMimes]).toEqual(["application/pdf", "image/png", "image/jpeg", "image/webp"]);
    expect(Object.keys(HR_DOCUMENT_EXTENSIONS).sort()).toEqual([...hrDocumentMimes].sort());
    expect(HR_DOCUMENT_EXTENSIONS["image/jpeg"]).toEqual([".jpg", ".jpeg"]);
    expect(HR_DOCUMENT_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(HR_DOCUMENT_RETENTION_DEFAULT_YEARS).toBe(8);
    expect([HR_DOCUMENT_REASON_MIN, HR_DOCUMENT_REASON_MAX]).toEqual([3, 500]);
  });
});

describe("hrDocumentTypeInputSchema", () => {
  it("hrDocumentTypeInputSchema is strict, trims, turns '' into null, and refuses MEDICAL without sensitive", () => {
    expect(hrDocumentTypeInputSchema.parse(VALID_TYPE)).toEqual({
      ...VALID_TYPE,
      name: "Visa copy",
      description: "A copy of the work visa.",
      uploadNotice: null
    });
    expect(hrDocumentTypeInputSchema.parse({ ...VALID_TYPE, description: null, uploadNotice: "" })).toMatchObject({ description: null, uploadNotice: null });

    // Strict: an extra key (an org id, an archived flag) is refused, not dropped.
    refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, orgId: "org-evil" });
    refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, archived: true });
    // Every key is required.
    const missing: Record<string, unknown> = { ...VALID_TYPE };
    delete missing.hasExpiry;
    refused(hrDocumentTypeInputSchema, missing);

    // Name: 2 to 80 after trimming.
    for (const name of ["", " a ", "x".repeat(81)]) {
      expect(refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, name }).map((i) => i.message)).toEqual(["Enter a name of 2 to 80 characters."]);
    }
    expect(hrDocumentTypeInputSchema.parse({ ...VALID_TYPE, name: ` ${"x".repeat(80)} ` }).name).toHaveLength(80);
    // Texts: at most 300 after trimming.
    refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, description: "d".repeat(301) });
    refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, uploadNotice: "n".repeat(301) });
    expect(hrDocumentTypeInputSchema.parse({ ...VALID_TYPE, uploadNotice: ` ${"n".repeat(300)} ` }).uploadNotice).toHaveLength(300);

    // MEDICAL must be sensitive (D5).
    const medical = refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, category: "MEDICAL", sensitive: false });
    expect(medical.map((i) => i.message)).toEqual(["A medical document type must be sensitive."]);
    expect(hrDocumentTypeInputSchema.parse({ ...VALID_TYPE, category: "MEDICAL", sensitive: true }).category).toBe("MEDICAL");
    // Booleans are booleans: no "true" strings on a JSON body.
    refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, sensitive: "true" });
  });

  it("hrDocumentTypeInputSchema refuses POLICY_ACK (3b) and a retention outside 1-50", () => {
    refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, category: "POLICY_ACK" });
    refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, category: "PAYSLIP" });
    for (const category of hrDocumentTypeEditableCategories) {
      expect(hrDocumentTypeInputSchema.safeParse({ ...VALID_TYPE, category, sensitive: true }).success, category).toBe(true);
    }
    for (const retentionYearsAfterExit of [0, 51, 7.5, -1, "8"]) refused(hrDocumentTypeInputSchema, { ...VALID_TYPE, retentionYearsAfterExit });
    for (const retentionYearsAfterExit of [1, 50]) {
      expect(hrDocumentTypeInputSchema.parse({ ...VALID_TYPE, retentionYearsAfterExit }).retentionYearsAfterExit).toBe(retentionYearsAfterExit);
    }
  });
});

describe("hrDocumentUploadFieldsSchema", () => {
  it("hrDocumentUploadFieldsSchema refuses a non-UUID typeId, an impossible date and an unknown key", () => {
    expect(hrDocumentUploadFieldsSchema.parse({ typeId: TYPE_ID })).toEqual({ typeId: TYPE_ID });
    // The seeded types' ids come from MySQL UUID() (version 1): never tighten this to v4-only.
    const seededV1 = "a1c24372-f7af-11f1-b1d8-502e912d75f9";
    expect(hrDocumentUploadFieldsSchema.parse({ typeId: seededV1 }).typeId).toBe(seededV1);
    expect(hrDocumentUploadFieldsSchema.parse({ typeId: TYPE_ID, expiresOn: "2031-02-28", maskedCopyConfirmed: "true" })).toEqual({
      typeId: TYPE_ID,
      expiresOn: "2031-02-28",
      maskedCopyConfirmed: "true"
    });

    for (const typeId of ["", "PAN_CARD", "not-a-uuid", `${TYPE_ID}x`]) {
      expect(refused(hrDocumentUploadFieldsSchema, { typeId }).map((i) => i.message)).toEqual(["Choose a document type."]);
    }
    refused(hrDocumentUploadFieldsSchema, {});

    for (const expiresOn of ["2031-02-30", "2031-13-01", "31-02-2031", "2031-2-1", "1899-12-31", "2101-01-01", ""]) {
      expect(refused(hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, expiresOn }).map((i) => i.message)).toEqual(["Enter a valid date (YYYY-MM-DD)."]);
    }
    for (const expiresOn of ["1900-01-01", "2100-12-31", "2028-02-29"]) {
      expect(hrDocumentUploadFieldsSchema.parse({ typeId: TYPE_ID, expiresOn }).expiresOn).toBe(expiresOn);
    }

    // Only the literal "true" confirms a masked copy.
    for (const maskedCopyConfirmed of ["false", "yes", "TRUE", ""]) refused(hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, maskedCopyConfirmed });
    // Strict: the uploader's file name, an owner id or anything else is refused.
    refused(hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, fileName: "scan.pdf" });
    refused(hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, userId: "someone-else" });
  });

  it("a label is trimmed and has 2 to 60 characters", () => {
    expect(hrDocumentUploadFieldsSchema.parse({ typeId: TYPE_ID, label: "  Test masters " }).label).toBe("Test masters");
    expect(hrDocumentUploadFieldsSchema.parse({ typeId: TYPE_ID, label: "x".repeat(60) }).label).toHaveLength(60);
    for (const label of ["", " a ", "x".repeat(61)]) expect(refused(hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, label })).toHaveLength(1);
  });

  it("the replacement form needs a reason and takes no type and no label", () => {
    expect(hrDocumentReplaceFieldsSchema.parse({ reason: " A clearer copy ", expiresOn: "2031-02-28" })).toEqual({ reason: "A clearer copy", expiresOn: "2031-02-28" });
    refused(hrDocumentReplaceFieldsSchema, {});
    refused(hrDocumentReplaceFieldsSchema, { reason: "ab" });
    refused(hrDocumentReplaceFieldsSchema, { reason: "A clearer copy", typeId: TYPE_ID });
    refused(hrDocumentReplaceFieldsSchema, { reason: "A clearer copy", label: "Test masters" });
  });

  it("a document type must say whether it allows several", () => {
    const { allowSeveral, ...rest } = VALID_TYPE;
    expect(allowSeveral).toBe(false);
    refused(hrDocumentTypeInputSchema, rest);
    expect(hrDocumentTypeInputSchema.parse({ ...VALID_TYPE, allowSeveral: true }).allowSeveral).toBe(true);
  });
});

describe("hrDocumentReasonSchema", () => {
  it("trims, enforces 3 to 500 characters, and is strict", () => {
    expect(hrDocumentReasonSchema.parse({ reason: "  Unreadable scan.  " })).toEqual({ reason: "Unreadable scan." });
    for (const reason of ["", "  ab  ", "r".repeat(501)]) {
      expect(refused(hrDocumentReasonSchema, { reason }).map((i) => i.message)).toEqual(["Enter a reason of 3 to 500 characters."]);
    }
    expect(hrDocumentReasonSchema.parse({ reason: "r".repeat(500) }).reason).toHaveLength(500);
    refused(hrDocumentReasonSchema, { reason: "Unreadable scan.", status: "VERIFIED" });
    refused(hrDocumentReasonSchema, {});
  });
});

describe("restricted and health types", () => {
  it("isRestrictedHrDocumentType is true for sensitive or MEDICAL; isHealthHrDocumentType only for MEDICAL", () => {
    for (const category of hrDocumentCategories) {
      expect(isRestrictedHrDocumentType({ sensitive: true, category }), category).toBe(true);
      expect(isRestrictedHrDocumentType({ sensitive: false, category }), category).toBe(category === "MEDICAL");
      expect(isHealthHrDocumentType({ category }), category).toBe(category === "MEDICAL");
    }
  });
});

describe("fixed messages", () => {
  it("no issue message contains the input it refused", () => {
    const MARKER = "ZZMARKER4242";
    const cases: Array<[{ safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } }, unknown]> = [
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, name: MARKER.repeat(10) }],
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, description: MARKER.repeat(30) }],
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, uploadNotice: MARKER.repeat(30) }],
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, category: MARKER }],
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, sensitive: MARKER }],
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, retentionYearsAfterExit: MARKER }],
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, [MARKER]: MARKER }],
      [hrDocumentTypeInputSchema, { ...VALID_TYPE, name: `${MARKER} medical`, category: "MEDICAL", sensitive: false }],
      [hrDocumentUploadFieldsSchema, { typeId: MARKER }],
      [hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, expiresOn: MARKER }],
      [hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, maskedCopyConfirmed: MARKER }],
      [hrDocumentUploadFieldsSchema, { typeId: TYPE_ID, [MARKER]: MARKER }],
      [hrDocumentReasonSchema, { reason: MARKER.repeat(50) }],
      [hrDocumentReasonSchema, { reason: "Unreadable scan.", [MARKER]: MARKER }]
    ];
    for (const [schema, input] of cases) {
      const issues = refused(schema, input);
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) expect(issue.message, JSON.stringify(input)).not.toContain(MARKER);
    }
  });
});
