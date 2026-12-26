/**
 * HRMS phase 4b, Task 1: the shared pre-joiner contract (`@timesheet/shared` hrms-pre-joiners.ts; spec 3.6;
 * plan 4b D1-D3, D8, D10) and the start schema's second subject.
 *
 * The shared package has no test runner, so the API tier pins it: the web validates with these same
 * schemas before sending and the API parses with them again (validate() discards its parse), so a rule
 * that drifts here drifts in both.
 *
 * Every refusal message is FIXED text that never quotes the input: a pre-joiner's name, personal email
 * and phone are personal data of a non-user (D2), and an echo would carry them into toasts, logs and
 * audit rows. All data here is invented and masked.
 */
import { describe, expect, it } from "vitest";
import {
  HR_HIDDEN_CHARACTERS_MESSAGE,
  HR_PRE_JOINER_CONVERT_WINDOW_DAYS,
  HR_PRE_JOINER_DEPARTMENT_MAX,
  HR_PRE_JOINER_DESIGNATION_MAX,
  HR_PRE_JOINER_EMAIL_MAX,
  HR_PRE_JOINER_EMPLOYEE_CODE_MAX,
  HR_PRE_JOINER_NAME_MAX,
  HR_PRE_JOINER_NAME_MIN,
  HR_PRE_JOINER_PHONE_PATTERN,
  HR_PRE_JOINER_PLANNED_FUTURE_DAYS,
  HR_PRE_JOINER_PLANNED_PAST_DAYS,
  HR_PRE_JOINER_RETENTION_DAYS,
  HR_PRE_JOINER_STATUS_LABELS,
  HR_PRE_JOINER_WITHDRAW_REASON_LABELS,
  HR_PRE_JOINER_WORK_EMAIL_MAX,
  HR_UNKNOWN_KEY_MESSAGE,
  hrChecklistStartSchema,
  hrPreJoinerConvertSchema,
  hrPreJoinerCreateSchema,
  hrPreJoinerListQuerySchema,
  hrPreJoinerStatuses,
  hrPreJoinerUpdateSchema,
  hrPreJoinerWithdrawReasons,
  hrPreJoinerWithdrawSchema
} from "@timesheet/shared";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";

const MANAGER_ID = "user-manager";
const SITE_ID = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";
const TEMPLATE_ID = "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f";
const PRE_JOINER_ID = "2b3c4d5e-6f70-4812-9a3b-4c5d6e7f8091";

const NAME = "Enter a name of 2 to 120 characters.";
const EMAIL = "Enter a valid email address.";
const PHONE = "Enter a phone number of 6 to 20 digits, spaces or + ( ) -.";
const DATE = "Enter a real date.";
const DESIGNATION = "Enter a designation of at most 120 characters.";
const DEPARTMENT = "Enter a department of at most 80 characters.";
const PERSON = "Choose a person from the list.";
const SITE = "Choose a site from the list.";
const EMPLOYMENT_TYPE = "Choose an employment type from the list.";
const REASON = "Choose a reason from the list.";
const EMPLOYEE_CODE = "Enter an employee ID of 1 to 64 characters.";
const EDIT = "Change at least one detail.";

const VALID = {
  name: "  Asha Test  ",
  personalEmail: "  Asha.Personal@Example.com ",
  phone: " +91 90000 00000 ",
  plannedJoinDate: "2027-01-05",
  designation: "  Analyst  ",
  department: "  Finance  ",
  managerId: MANAGER_ID,
  siteId: SITE_ID,
  employmentType: "FULL_TIME"
};

const PARSED = {
  name: "Asha Test",
  personalEmail: "asha.personal@example.com",
  phone: "+91 90000 00000",
  plannedJoinDate: "2027-01-05",
  designation: "Analyst",
  department: "Finance",
  managerId: MANAGER_ID,
  siteId: SITE_ID,
  employmentType: "FULL_TIME"
};

const CONVERT = { workEmail: "  Asha.Test@Example.com ", employeeCode: "  EMP-0042 ", joinDate: "2027-01-05" };

type Schema = { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } };

function refused(schema: Schema, input: unknown) {
  const result = schema.safeParse(input);
  expect(result.success, JSON.stringify(input).slice(0, 200)).toBe(false);
  return result.error?.issues ?? [];
}

const messages = (schema: Schema, input: unknown) => refused(schema, input).map((i) => i.message);
const create = (over: Record<string, unknown>) => ({ ...VALID, ...over });

describe("the shared pre-joiner contract", () => {
  it("hrPreJoinerCreateSchema is strict, trims, turns '' into null, needs name and plannedJoinDate, and enforces every limit", () => {
    expect([HR_PRE_JOINER_NAME_MIN, HR_PRE_JOINER_NAME_MAX, HR_PRE_JOINER_DESIGNATION_MAX, HR_PRE_JOINER_DEPARTMENT_MAX]).toEqual([2, 120, 120, 80]);
    expect([HR_PRE_JOINER_EMAIL_MAX, HR_PRE_JOINER_WORK_EMAIL_MAX, HR_PRE_JOINER_EMPLOYEE_CODE_MAX]).toEqual([254, 191, 64]);
    expect([HR_PRE_JOINER_PLANNED_PAST_DAYS, HR_PRE_JOINER_PLANNED_FUTURE_DAYS, HR_PRE_JOINER_CONVERT_WINDOW_DAYS, HR_PRE_JOINER_RETENTION_DAYS]).toEqual([30, 365, 30, 180]);
    expect([...hrPreJoinerStatuses]).toEqual(["OFFERED", "ACCEPTED", "JOINED", "WITHDRAWN"]);
    expect(HR_PRE_JOINER_STATUS_LABELS).toEqual({ OFFERED: "Offer made", ACCEPTED: "Offer accepted", JOINED: "Joined", WITHDRAWN: "Withdrawn" });
    expect([...hrPreJoinerWithdrawReasons]).toEqual(["DECLINED_OFFER", "OFFER_WITHDRAWN", "NO_SHOW", "OTHER"]);
    expect(HR_PRE_JOINER_WITHDRAW_REASON_LABELS).toEqual({
      DECLINED_OFFER: "They declined the offer",
      OFFER_WITHDRAWN: "We withdrew the offer",
      NO_SHOW: "They didn't join",
      OTHER: "Another reason"
    });

    // Trimmed; the personal email lower-cased.
    expect(hrPreJoinerCreateSchema.parse(VALID)).toEqual(PARSED);
    // Only name and plannedJoinDate are required: every other key, absent, is null.
    expect(hrPreJoinerCreateSchema.parse({ name: "Asha Test", plannedJoinDate: "2027-01-05" })).toEqual({
      name: "Asha Test",
      personalEmail: null,
      phone: null,
      plannedJoinDate: "2027-01-05",
      designation: null,
      department: null,
      managerId: null,
      siteId: null,
      employmentType: null
    });
    // Blank text (after trimming) is null, never "".
    expect(hrPreJoinerCreateSchema.parse(create({ personalEmail: "   ", phone: " ", designation: "  ", department: "" }))).toMatchObject({
      personalEmail: null,
      phone: null,
      designation: null,
      department: null
    });
    expect(hrPreJoinerCreateSchema.parse(create({ managerId: null, siteId: null, employmentType: null }))).toMatchObject({ managerId: null, siteId: null, employmentType: null });
    for (const key of ["name", "plannedJoinDate"]) {
      const input: Record<string, unknown> = { ...VALID };
      delete input[key];
      expect(messages(hrPreJoinerCreateSchema, input), key).toEqual([key === "name" ? NAME : DATE]);
    }

    // Strict: an extra key (an org id, a status, a user id) is refused with the fixed message.
    for (const extra of [{ orgId: "org-evil" }, { status: "JOINED" }, { userId: "user-asha" }, { dateOfBirth: "1990-01-01" }]) {
      expect(messages(hrPreJoinerCreateSchema, { ...VALID, ...extra }), Object.keys(extra)[0]).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    }

    // Name 2-120, designation at most 120, department at most 80, after trimming.
    expect(messages(hrPreJoinerCreateSchema, create({ name: "  A  " }))).toEqual([NAME]);
    expect(messages(hrPreJoinerCreateSchema, create({ name: "x".repeat(121) }))).toEqual([NAME]);
    expect(messages(hrPreJoinerCreateSchema, create({ name: null }))).toEqual([NAME]);
    expect(hrPreJoinerCreateSchema.parse(create({ name: "Al" })).name).toBe("Al");
    expect(hrPreJoinerCreateSchema.parse(create({ name: "x".repeat(120) })).name).toHaveLength(120);
    expect(messages(hrPreJoinerCreateSchema, create({ designation: "x".repeat(121) }))).toEqual([DESIGNATION]);
    expect(hrPreJoinerCreateSchema.parse(create({ designation: "x".repeat(120) })).designation).toHaveLength(120);
    expect(messages(hrPreJoinerCreateSchema, create({ department: "x".repeat(81) }))).toEqual([DEPARTMENT]);
    expect(hrPreJoinerCreateSchema.parse(create({ department: "x".repeat(80) })).department).toHaveLength(80);
    // The personal email: at most 254.
    const longLocal = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(57)}.com`;
    expect(longLocal).toHaveLength(254);
    expect(hrPreJoinerCreateSchema.parse(create({ personalEmail: longLocal })).personalEmail).toBe(longLocal);
    expect(messages(hrPreJoinerCreateSchema, create({ personalEmail: `${longLocal.slice(0, -4)}x.com` }))).toEqual([EMAIL]);
    // Ids are 1-191 characters (User ids are not always UUIDs).
    expect(hrPreJoinerCreateSchema.parse(create({ managerId: "u".repeat(191) })).managerId).toHaveLength(191);
    expect(messages(hrPreJoinerCreateSchema, create({ managerId: "u".repeat(192) }))).toEqual([PERSON]);
    expect(messages(hrPreJoinerCreateSchema, create({ managerId: "" }))).toEqual([PERSON]);
    expect(messages(hrPreJoinerCreateSchema, create({ managerId: 7 }))).toEqual([PERSON]);
    expect(messages(hrPreJoinerCreateSchema, create({ siteId: "" }))).toEqual([SITE]);
    expect(messages(hrPreJoinerCreateSchema, create({ siteId: "s".repeat(192) }))).toEqual([SITE]);
    // Every employment type of the User enum.
    for (const employmentType of ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"]) {
      expect(hrPreJoinerCreateSchema.parse(create({ employmentType })).employmentType).toBe(employmentType);
    }
  });

  it("refuses a bad email, a phone with letters, 2026-02-30 and an unknown employment type with the fixed messages", () => {
    for (const personalEmail of ["asha", "asha@", "@example.com", "asha test@example.com", 42]) {
      expect(messages(hrPreJoinerCreateSchema, create({ personalEmail })), String(personalEmail)).toEqual([EMAIL]);
    }
    expect(HR_PRE_JOINER_PHONE_PATTERN.source).toBe("^\\+?[0-9 ()-]{6,20}$");
    for (const phone of ["+91 9000O 00000", "call me", "12345", "+".concat("9".repeat(21)), "90000-00000 ext 4", "------", "(  ) - - (12)", 9000000000]) {
      expect(messages(hrPreJoinerCreateSchema, create({ phone })), String(phone)).toEqual([PHONE]);
    }
    for (const phone of ["+91 90000 00000", "(080) 4000-0000", "900000"]) expect(hrPreJoinerCreateSchema.parse(create({ phone })).phone).toBe(phone);
    for (const plannedJoinDate of ["2026-02-30", "2027-02-29", "2026-13-01", "2026-1-5", "05/01/2027", "2027-01-05T00:00:00Z", "", 20270105, null]) {
      expect(messages(hrPreJoinerCreateSchema, create({ plannedJoinDate })), String(plannedJoinDate)).toEqual([DATE]);
    }
    expect(hrPreJoinerCreateSchema.parse(create({ plannedJoinDate: "2028-02-29" })).plannedJoinDate).toBe("2028-02-29");
    for (const employmentType of ["FREELANCE", "full_time", "", 1]) {
      expect(messages(hrPreJoinerCreateSchema, create({ employmentType })), String(employmentType)).toEqual([EMPLOYMENT_TYPE]);
    }
    // Withdraw: a reason from the list only (never free text, D2/D3), strict.
    for (const reason of hrPreJoinerWithdrawReasons) expect(hrPreJoinerWithdrawSchema.parse({ reason })).toEqual({ reason });
    for (const reason of ["They found another job", "declined_offer", "", null]) {
      expect(messages(hrPreJoinerWithdrawSchema, { reason }), String(reason)).toEqual([REASON]);
    }
    expect(messages(hrPreJoinerWithdrawSchema, {})).toEqual([REASON]);
    expect(messages(hrPreJoinerWithdrawSchema, { reason: "OTHER", note: "Moved city" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("hrPreJoinerUpdateSchema needs at least one key", () => {
    expect(messages(hrPreJoinerUpdateSchema, {})).toEqual([EDIT]);
    expect(messages(hrPreJoinerUpdateSchema, { personalEmail: undefined })).toEqual([EDIT]);
    // Any one key is an edit; it is parsed by the create rules.
    expect(hrPreJoinerUpdateSchema.parse({ plannedJoinDate: "2027-01-19" })).toEqual({ plannedJoinDate: "2027-01-19" });
    expect(hrPreJoinerUpdateSchema.parse({ managerId: MANAGER_ID })).toEqual({ managerId: MANAGER_ID });
    expect(hrPreJoinerUpdateSchema.parse({ name: "  Asha Test  " })).toEqual({ name: "Asha Test" });
    expect(hrPreJoinerUpdateSchema.parse(VALID)).toEqual(PARSED);
    // null (or blank text) clears an optional key, and is an edit all the same.
    expect(hrPreJoinerUpdateSchema.parse({ managerId: null })).toEqual({ managerId: null });
    expect(hrPreJoinerUpdateSchema.parse({ phone: "  " })).toEqual({ phone: null });
    expect(hrPreJoinerUpdateSchema.parse({ personalEmail: null, siteId: null })).toEqual({ personalEmail: null, siteId: null });
    // The required fields cannot be cleared.
    expect(messages(hrPreJoinerUpdateSchema, { name: null })).toEqual([NAME]);
    expect(messages(hrPreJoinerUpdateSchema, { plannedJoinDate: null })).toEqual([DATE]);
    expect(messages(hrPreJoinerUpdateSchema, { plannedJoinDate: "2026-02-30" })).toEqual([DATE]);
    // Strict.
    expect(messages(hrPreJoinerUpdateSchema, { name: "Asha Test", status: "ACCEPTED" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    expect(messages(hrPreJoinerUpdateSchema, { status: "ACCEPTED" })).toContain(HR_UNKNOWN_KEY_MESSAGE);
  });

  it("hrPreJoinerConvertSchema needs workEmail and joinDate, lower-cases the email, and refuses a 65-character employee ID", () => {
    expect(hrPreJoinerConvertSchema.parse(CONVERT)).toEqual({ workEmail: "asha.test@example.com", employeeCode: "EMP-0042", joinDate: "2027-01-05", workPhone: null });
    expect(hrPreJoinerConvertSchema.parse({ ...CONVERT, workPhone: " +91 90000 00001 ", templateId: TEMPLATE_ID })).toEqual({
      workEmail: "asha.test@example.com",
      employeeCode: "EMP-0042",
      joinDate: "2027-01-05",
      workPhone: "+91 90000 00001",
      templateId: TEMPLATE_ID
    });
    expect(hrPreJoinerConvertSchema.parse({ ...CONVERT, workPhone: "   " }).workPhone).toBeNull();
    expect(hrPreJoinerConvertSchema.parse({ ...CONVERT, workPhone: null }).workPhone).toBeNull();
    for (const key of ["workEmail", "joinDate"]) {
      const input: Record<string, unknown> = { ...CONVERT };
      delete input[key];
      expect(messages(hrPreJoinerConvertSchema, input), key).toEqual([{ workEmail: EMAIL, joinDate: DATE }[key]]);
    }
    // Programme phase 1: optional, because a number series may give the code. The service refuses a missing one when none does.
    expect(hrPreJoinerConvertSchema.parse({ workEmail: CONVERT.workEmail, joinDate: CONVERT.joinDate }).employeeCode).toBeUndefined();
    expect(hrPreJoinerConvertSchema.parse({ ...CONVERT, employeeCodeReason: "  Kept from the old system " }).employeeCodeReason).toBe("Kept from the old system");
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, employeeCodeReason: "x".repeat(201) })).toEqual(["Give a reason of 200 characters or fewer."]);
    // The work email: at most 191 (the User.email index).
    const at191 = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(58)}.com`;
    expect(at191).toHaveLength(191);
    expect(hrPreJoinerConvertSchema.parse({ ...CONVERT, workEmail: at191 }).workEmail).toBe(at191);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, workEmail: `${at191.slice(0, -4)}x.com` })).toEqual([EMAIL]);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, workEmail: "asha.test" })).toEqual([EMAIL]);
    // The employee ID: 1-64 after trimming.
    expect(hrPreJoinerConvertSchema.parse({ ...CONVERT, employeeCode: "E".repeat(64) }).employeeCode).toHaveLength(64);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, employeeCode: "E".repeat(65) })).toEqual([EMPLOYEE_CODE]);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, employeeCode: "   " })).toEqual([EMPLOYEE_CODE]);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, employeeCode: 42 })).toEqual([EMPLOYEE_CODE]);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, joinDate: "2026-02-30" })).toEqual([DATE]);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, workPhone: "call me" })).toEqual([PHONE]);
    expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, templateId: "STANDARD_JOINING" })).toEqual(["Choose a checklist template from the list."]);
    // Strict: the pre-joiner's own fields are copied by the API, never sent again; no role, no password.
    for (const extra of [{ role: "SUPER_ADMIN" }, { password: "x" }, { name: "Asha Test" }, { personalEmail: "asha.personal@example.com" }]) {
      expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, ...extra }), Object.keys(extra)[0]).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    }

    // The list query: status from its list, take 1-50 from text (no z.coerce), strict.
    expect(hrPreJoinerListQuerySchema.parse({})).toEqual({});
    expect(hrPreJoinerListQuerySchema.parse({ status: "upcoming", take: "25", cursor: PRE_JOINER_ID })).toEqual({ status: "upcoming", take: 25, cursor: PRE_JOINER_ID });
    expect(hrPreJoinerListQuerySchema.parse({ take: 50 })).toEqual({ take: 50 });
    for (const take of ["0", "51", "2.5", "-1", "ten", ""]) expect(refused(hrPreJoinerListQuerySchema, { take }).length, take).toBeGreaterThan(0);
    expect(refused(hrPreJoinerListQuerySchema, { status: "OFFERED" }).length).toBeGreaterThan(0);
    expect(messages(hrPreJoinerListQuerySchema, { kind: "ONBOARDING" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("hrChecklistStartSchema takes exactly one of subjectUserId and preJoinerId", () => {
    expect(hrChecklistStartSchema.parse({ templateId: TEMPLATE_ID, subjectUserId: "user-asha" })).toEqual({ templateId: TEMPLATE_ID, subjectUserId: "user-asha" });
    expect(hrChecklistStartSchema.parse({ templateId: TEMPLATE_ID, preJoinerId: PRE_JOINER_ID })).toEqual({ templateId: TEMPLATE_ID, preJoinerId: PRE_JOINER_ID });
    // Neither, or both: one fixed message.
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID })).toEqual([PERSON]);
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, subjectUserId: "user-asha", preJoinerId: PRE_JOINER_ID })).toEqual([PERSON]);
    // Each id is 1-191 characters.
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, preJoinerId: "" })).toEqual([PERSON]);
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, preJoinerId: "p".repeat(192) })).toEqual([PERSON]);
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, preJoinerId: null })).toEqual([PERSON]);
    expect(messages(hrChecklistStartSchema, { templateId: "STANDARD_JOINING", preJoinerId: PRE_JOINER_ID })).toEqual(["Choose a checklist template from the list."]);
    // Still strict.
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, preJoinerId: PRE_JOINER_ID, actorId: "user-hr" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("refuses hidden formatting in the name, designation and department", () => {
    // The 3b rule: control, bidi, zero-width space and BOM characters; ZWNJ/ZWJ (Indic scripts) stay.
    for (const ch of ["\u0000", "\u001b", "‮", "⁦", "​", " ", "﻿"]) {
      const code = ch.charCodeAt(0).toString(16);
      expect(messages(hrPreJoinerCreateSchema, create({ name: `Asha${ch} Test` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPreJoinerCreateSchema, create({ designation: `Ana${ch}lyst` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPreJoinerCreateSchema, create({ department: `Fin${ch}ance` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPreJoinerUpdateSchema, { name: `Asha${ch} Test` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPreJoinerConvertSchema, { ...CONVERT, employeeCode: `EMP${ch}42` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
    }
    // Other scripts with their joiners are ordinary text.
    expect(hrPreJoinerCreateSchema.parse(create({ name: "क्‍ष र्‌य" })).name).toBe("क्‍ष र्‌य");
  });

  it("no issue message contains the input it refused", () => {
    const MARKER = "ZZMARKER4242";
    const cases: Array<[Schema, unknown]> = [
      [hrPreJoinerCreateSchema, create({ name: MARKER.repeat(11) })],
      [hrPreJoinerCreateSchema, create({ name: 42 })],
      [hrPreJoinerCreateSchema, create({ personalEmail: MARKER })],
      [hrPreJoinerCreateSchema, create({ personalEmail: `${MARKER}@${"x".repeat(250)}.com` })],
      [hrPreJoinerCreateSchema, create({ phone: MARKER })],
      [hrPreJoinerCreateSchema, create({ plannedJoinDate: MARKER })],
      [hrPreJoinerCreateSchema, create({ designation: MARKER.repeat(11) })],
      [hrPreJoinerCreateSchema, create({ department: MARKER.repeat(7) })],
      [hrPreJoinerCreateSchema, create({ managerId: MARKER.repeat(20) })],
      [hrPreJoinerCreateSchema, create({ siteId: MARKER.repeat(20) })],
      [hrPreJoinerCreateSchema, create({ employmentType: MARKER })],
      [hrPreJoinerCreateSchema, create({ name: `${MARKER}‮` })],
      [hrPreJoinerCreateSchema, { ...VALID, [MARKER]: MARKER }],
      [hrPreJoinerUpdateSchema, { [MARKER]: MARKER }],
      [hrPreJoinerUpdateSchema, { phone: MARKER }],
      [hrPreJoinerWithdrawSchema, { reason: MARKER }],
      [hrPreJoinerWithdrawSchema, { reason: "OTHER", [MARKER]: MARKER }],
      [hrPreJoinerConvertSchema, { ...CONVERT, workEmail: MARKER }],
      [hrPreJoinerConvertSchema, { ...CONVERT, workEmail: `${MARKER}@${"x".repeat(190)}.com` }],
      [hrPreJoinerConvertSchema, { ...CONVERT, employeeCode: MARKER.repeat(6) }],
      [hrPreJoinerConvertSchema, { ...CONVERT, joinDate: MARKER }],
      [hrPreJoinerConvertSchema, { ...CONVERT, workPhone: MARKER }],
      [hrPreJoinerConvertSchema, { ...CONVERT, templateId: MARKER }],
      [hrPreJoinerConvertSchema, { ...CONVERT, [MARKER]: MARKER }],
      [hrPreJoinerListQuerySchema, { status: MARKER }],
      [hrPreJoinerListQuerySchema, { take: MARKER }],
      [hrPreJoinerListQuerySchema, { cursor: MARKER.repeat(20) }],
      [hrChecklistStartSchema, { templateId: TEMPLATE_ID, preJoinerId: MARKER.repeat(20) }],
      [hrChecklistStartSchema, { templateId: TEMPLATE_ID, subjectUserId: MARKER, preJoinerId: MARKER }]
    ];
    for (const [schema, input] of cases) {
      const issues = refused(schema, input);
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) expect(issue.message, JSON.stringify(input).slice(0, 120)).not.toContain(MARKER);
    }
  });

  it("TENANT_CLIENT_OMIT omits HrPreJoiner.personalEmail and phone (D2)", () => {
    const omit = (TENANT_CLIENT_OMIT as Record<string, Record<string, boolean>>).hrPreJoiner;
    expect(omit).toEqual({ personalEmail: true, phone: true });
  });
});
