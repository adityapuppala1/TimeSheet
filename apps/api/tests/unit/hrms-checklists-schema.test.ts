/**
 * HRMS phase 4a, Task 1: the shared checklist contract (`@timesheet/shared` hrms-checklists.ts; spec 3.3;
 * plan 4a D1, D3, D4, D7, D14).
 *
 * The shared package has no test runner, so the API tier pins it: the web validates with these same
 * schemas before sending and the API parses with them again (validate() discards its parse), so a rule
 * that drifts here drifts in both.
 *
 * Every refusal message is FIXED text that never quotes the input: a task title or a note echoed back
 * would carry whatever a user typed into toasts, logs and audit rows (D14). All data here is invented.
 */
import { describe, expect, it } from "vitest";
import {
  HR_CHECKLIST_DESCRIPTION_MAX,
  HR_CHECKLIST_KIND_LABELS,
  HR_CHECKLIST_LIVE_KINDS,
  HR_CHECKLIST_NAMED_OWNER_ROLES,
  HR_CHECKLIST_NAME_MAX,
  HR_CHECKLIST_NAME_MIN,
  HR_CHECKLIST_NOTE_MAX,
  HR_CHECKLIST_NOTE_MIN,
  HR_CHECKLIST_OFFSET_MAX,
  HR_CHECKLIST_OFFSET_MIN,
  HR_CHECKLIST_OWNER_LABELS,
  HR_CHECKLIST_REMIND_EVERY_DAYS,
  HR_CHECKLIST_START_PAST_DAYS,
  HR_CHECKLIST_TASKS_MAX,
  HR_CHECKLIST_TASK_DESCRIPTION_MAX,
  HR_CHECKLIST_TASK_TITLE_MAX,
  HR_CHECKLIST_TASK_TITLE_MIN,
  HR_HIDDEN_CHARACTERS_MESSAGE,
  HR_UNKNOWN_KEY_MESSAGE,
  hrChecklistArchiveSchema,
  hrChecklistCancelSchema,
  hrChecklistDoneSchema,
  hrChecklistKinds,
  hrChecklistNoteSchema,
  hrChecklistOwnerRoles,
  hrChecklistRunStatuses,
  hrChecklistStartSchema,
  hrChecklistTaskEditSchema,
  hrChecklistTaskStatuses,
  hrChecklistTemplateInputSchema
} from "@timesheet/shared";

const TEMPLATE_ID = "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f";
const DOC_TYPE_ID = "3f2b8c1e-6d4a-4f7b-9c2e-1a5d7e9f0b3c";
/** User ids are not all UUIDs (1b USER_ID_MAX): a seeded "user-..." id is a valid person id. */
const OWNER_ID = "user-it-owner";

const NAME = "Enter a name of 3 to 80 characters.";
const DESCRIPTION = "Enter a description of at most 300 characters.";
const TITLE = "Enter a task title of 3 to 120 characters.";
const TASK_DESCRIPTION = "Enter a task description of at most 500 characters.";
const TASKS = "Add between 1 and 50 tasks.";
const OFFSET = "Enter a number of days between -90 and 365.";
const AUTOMATIC = "The manager and the person are found automatically.";
const PERSON = "Choose a person from the list.";
const NOTE = "Enter a note of 3 to 500 characters.";
const DATE = "Enter a real date.";
const EDIT = "Change the owner or the due date.";

const task = (over: Record<string, unknown> = {}) => ({
  title: "Prepare the laptop and work accounts",
  description: null,
  ownerRole: "IT",
  ownerUserId: OWNER_ID,
  offsetDays: -2,
  required: true,
  requiresDocumentTypeId: null,
  ...over
});

const VALID = {
  kind: "ONBOARDING",
  name: "  Engineering joining  ",
  description: "  For new engineers.  ",
  tasks: [task(), task({ title: "  Share your PAN card  ", ownerRole: "EMPLOYEE", ownerUserId: null, offsetDays: 0, requiresDocumentTypeId: DOC_TYPE_ID })]
};

type Schema = { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } };

function refused(schema: Schema, input: unknown) {
  const result = schema.safeParse(input);
  expect(result.success, JSON.stringify(input).slice(0, 200)).toBe(false);
  return result.error?.issues ?? [];
}

const messages = (schema: Schema, input: unknown) => refused(schema, input).map((i) => i.message);
const withTask = (over: Record<string, unknown>) => ({ ...VALID, tasks: [task(over)] });

describe("the shared checklist contract", () => {
  it("hrChecklistTemplateInputSchema is strict, trims, turns '' into null, and enforces every limit", () => {
    expect([HR_CHECKLIST_NAME_MIN, HR_CHECKLIST_NAME_MAX, HR_CHECKLIST_DESCRIPTION_MAX]).toEqual([3, 80, 300]);
    expect([HR_CHECKLIST_TASK_TITLE_MIN, HR_CHECKLIST_TASK_TITLE_MAX, HR_CHECKLIST_TASK_DESCRIPTION_MAX]).toEqual([3, 120, 500]);
    expect([HR_CHECKLIST_TASKS_MAX, HR_CHECKLIST_OFFSET_MIN, HR_CHECKLIST_OFFSET_MAX]).toEqual([50, -90, 365]);
    expect([HR_CHECKLIST_NOTE_MIN, HR_CHECKLIST_NOTE_MAX, HR_CHECKLIST_START_PAST_DAYS, HR_CHECKLIST_REMIND_EVERY_DAYS]).toEqual([3, 500, 30, 7]);

    expect(hrChecklistTemplateInputSchema.parse(VALID)).toEqual({
      kind: "ONBOARDING",
      name: "Engineering joining",
      description: "For new engineers.",
      tasks: [
        task(),
        // Order is array order; text is trimmed; the document type id stays as given.
        task({ title: "Share your PAN card", ownerRole: "EMPLOYEE", ownerUserId: null, offsetDays: 0, requiresDocumentTypeId: DOC_TYPE_ID })
      ]
    });
    // Blank text is null, never "".
    expect(hrChecklistTemplateInputSchema.parse({ ...VALID, description: "   " }).description).toBeNull();
    expect(hrChecklistTemplateInputSchema.parse({ ...VALID, description: null }).description).toBeNull();
    expect(hrChecklistTemplateInputSchema.parse(withTask({ description: "  " })).tasks[0].description).toBeNull();
    expect(hrChecklistTemplateInputSchema.parse(withTask({ description: "  Bring it to the desk.  " })).tasks[0].description).toBe("Bring it to the desk.");
    // A non-UUID user id is a person id all the same; 191 characters is the column's limit.
    expect(hrChecklistTemplateInputSchema.parse(withTask({ ownerUserId: "u".repeat(191) })).tasks[0].ownerUserId).toHaveLength(191);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ ownerUserId: "u".repeat(192) }))).toEqual([PERSON]);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ ownerUserId: "" }))).toEqual([PERSON]);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ ownerUserId: 42 }))).toEqual([PERSON]);
    // The document type is a UUID from the list.
    expect(messages(hrChecklistTemplateInputSchema, withTask({ ownerRole: "EMPLOYEE", ownerUserId: null, requiresDocumentTypeId: "PAN_CARD" }))).toEqual([
      "Choose a document type from the list."
    ]);

    // Strict at both levels: an extra key (an org id, a version, a template id) is refused with the fixed message.
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, orgId: "org-evil" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, version: 3 })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ templateId: TEMPLATE_ID }))).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    // Every key is required.
    for (const key of Object.keys(VALID)) {
      const input: Record<string, unknown> = { ...VALID };
      delete input[key];
      refused(hrChecklistTemplateInputSchema, input);
    }
    for (const key of Object.keys(task())) {
      const input: Record<string, unknown> = task();
      delete input[key];
      refused(hrChecklistTemplateInputSchema, { ...VALID, tasks: [input] });
    }

    // Kind and owner come from their lists.
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, kind: "PROBATION" })).toEqual(["Choose a kind of checklist from the list."]);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ ownerRole: "SUPER_ADMIN", ownerUserId: null }))).toEqual(["Choose an owner from the list."]);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ required: "yes" }))).toEqual(["Choose whether the task is required."]);

    // Name 3-80, description at most 300, after trimming.
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, name: "  ab  " })).toEqual([NAME]);
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, name: "x".repeat(81) })).toEqual([NAME]);
    expect(hrChecklistTemplateInputSchema.parse({ ...VALID, name: "x".repeat(80) }).name).toHaveLength(80);
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, description: "x".repeat(301) })).toEqual([DESCRIPTION]);
    expect(hrChecklistTemplateInputSchema.parse({ ...VALID, description: "x".repeat(300) }).description).toHaveLength(300);

    // Task title 3-120, task description at most 500.
    expect(messages(hrChecklistTemplateInputSchema, withTask({ title: " ab " }))).toEqual([TITLE]);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ title: "x".repeat(121) }))).toEqual([TITLE]);
    expect(hrChecklistTemplateInputSchema.parse(withTask({ title: "x".repeat(120) })).tasks[0].title).toHaveLength(120);
    expect(messages(hrChecklistTemplateInputSchema, withTask({ description: "x".repeat(501) }))).toEqual([TASK_DESCRIPTION]);
    expect(hrChecklistTemplateInputSchema.parse(withTask({ description: "x".repeat(500) })).tasks[0].description).toHaveLength(500);
  });

  it("refuses an ownerUserId on a MANAGER or EMPLOYEE task with the fixed message", () => {
    expect([...HR_CHECKLIST_NAMED_OWNER_ROLES]).toEqual(["HR", "IT", "FINANCE", "ADMIN"]);
    for (const ownerRole of ["MANAGER", "EMPLOYEE"]) {
      expect(messages(hrChecklistTemplateInputSchema, withTask({ ownerRole, ownerUserId: OWNER_ID })), ownerRole).toEqual([AUTOMATIC]);
      expect(hrChecklistTemplateInputSchema.parse(withTask({ ownerRole, ownerUserId: null })).tasks[0]).toMatchObject({ ownerRole, ownerUserId: null });
    }
    // The named owners may name a person, or leave the task to the HR queue.
    for (const ownerRole of HR_CHECKLIST_NAMED_OWNER_ROLES) {
      expect(hrChecklistTemplateInputSchema.parse(withTask({ ownerRole, ownerUserId: OWNER_ID })).tasks[0].ownerUserId, ownerRole).toBe(OWNER_ID);
      expect(hrChecklistTemplateInputSchema.parse(withTask({ ownerRole, ownerUserId: null })).tasks[0].ownerUserId, ownerRole).toBeNull();
    }
  });

  it("refuses a fractional or out-of-range offset and 0 or 51 tasks", () => {
    for (const offsetDays of [1.5, -91, 366, Number.NaN, Number.POSITIVE_INFINITY, "3", null]) {
      expect(messages(hrChecklistTemplateInputSchema, withTask({ offsetDays })), String(offsetDays)).toEqual([OFFSET]);
    }
    for (const offsetDays of [-90, 0, 365]) expect(hrChecklistTemplateInputSchema.parse(withTask({ offsetDays })).tasks[0].offsetDays).toBe(offsetDays);

    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, tasks: [] })).toEqual([TASKS]);
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, tasks: Array.from({ length: 51 }, () => task()) })).toEqual([TASKS]);
    expect(messages(hrChecklistTemplateInputSchema, { ...VALID, tasks: "Prepare the laptop" })).toEqual([TASKS]);
    expect(hrChecklistTemplateInputSchema.parse({ ...VALID, tasks: Array.from({ length: 50 }, () => task()) }).tasks).toHaveLength(50);
  });

  it("refuses hidden formatting in a title, a description and a note", () => {
    // The 3b rule: control, bidi, zero-width space and BOM characters; ZWNJ/ZWJ (Indic scripts) stay.
    for (const ch of ["\u0000", "\u001b", "‮", "⁦", "​", " ", "﻿"]) {
      const code = ch.charCodeAt(0).toString(16);
      expect(messages(hrChecklistTemplateInputSchema, { ...VALID, name: `Engineering${ch} joining` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrChecklistTemplateInputSchema, { ...VALID, description: `For new${ch} engineers` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrChecklistTemplateInputSchema, withTask({ title: `Prepare${ch} the laptop` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrChecklistTemplateInputSchema, withTask({ description: `Bring it${ch} over` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrChecklistNoteSchema, { note: `Waiting${ch} on IT` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrChecklistDoneSchema, { note: `Handed${ch} over` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrChecklistCancelSchema, { reason: `Started${ch} twice` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
    }
    // Tab and new lines are ordinary text in a note; so are other scripts with their joiners.
    const kept = "Line one\tTabbed\r\nLine two क्‍ष र्‌य";
    expect(hrChecklistNoteSchema.parse({ note: kept })).toEqual({ note: kept });
  });

  it("the note, cancel, done, start and archive schemas are strict and enforce their limits", () => {
    // Block and skip: a note is required, 3-500 after trimming.
    expect(hrChecklistNoteSchema.parse({ note: "  Waiting on the vendor.  " })).toEqual({ note: "Waiting on the vendor." });
    expect(messages(hrChecklistNoteSchema, {})).toEqual([NOTE]);
    expect(messages(hrChecklistNoteSchema, { note: "  ab  " })).toEqual([NOTE]);
    expect(messages(hrChecklistNoteSchema, { note: "x".repeat(501) })).toEqual([NOTE]);
    expect(hrChecklistNoteSchema.parse({ note: "x".repeat(500) }).note).toHaveLength(500);
    expect(messages(hrChecklistNoteSchema, { note: "Waiting.", userId: OWNER_ID })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);

    // Done: the note is optional; blank is absent; present, it is 3-500.
    expect(hrChecklistDoneSchema.parse({})).toEqual({});
    expect(hrChecklistDoneSchema.parse({ note: "   " })).toEqual({});
    expect(hrChecklistDoneSchema.parse({ note: "  Handed over.  " })).toEqual({ note: "Handed over." });
    expect(messages(hrChecklistDoneSchema, { note: "ab" })).toEqual([NOTE]);
    expect(messages(hrChecklistDoneSchema, { note: "x".repeat(501) })).toEqual([NOTE]);
    expect(messages(hrChecklistDoneSchema, { note: null })).toEqual([NOTE]);
    expect(messages(hrChecklistDoneSchema, { status: "DONE" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);

    // Cancel: a reason is required, 3-500.
    const REASON = "Enter a reason of 3 to 500 characters.";
    expect(hrChecklistCancelSchema.parse({ reason: "  Started by mistake.  " })).toEqual({ reason: "Started by mistake." });
    expect(messages(hrChecklistCancelSchema, {})).toEqual([REASON]);
    expect(messages(hrChecklistCancelSchema, { reason: "no" })).toEqual([REASON]);
    expect(messages(hrChecklistCancelSchema, { reason: "x".repeat(501) })).toEqual([REASON]);
    expect(messages(hrChecklistCancelSchema, { reason: "Started by mistake.", runId: TEMPLATE_ID })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);

    // Start: a template UUID and a person id (not always a UUID).
    expect(hrChecklistStartSchema.parse({ templateId: TEMPLATE_ID, subjectUserId: "user-asha" })).toEqual({ templateId: TEMPLATE_ID, subjectUserId: "user-asha" });
    expect(messages(hrChecklistStartSchema, { templateId: "STANDARD_JOINING", subjectUserId: "user-asha" })).toEqual(["Choose a checklist template from the list."]);
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, subjectUserId: "" })).toEqual([PERSON]);
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, subjectUserId: "u".repeat(192) })).toEqual([PERSON]);
    expect(messages(hrChecklistStartSchema, { templateId: TEMPLATE_ID, subjectUserId: "user-asha", actorId: "user-hr" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);

    // Archive: a boolean, strict.
    expect(hrChecklistArchiveSchema.parse({ archived: true })).toEqual({ archived: true });
    expect(messages(hrChecklistArchiveSchema, { archived: "true" })).toEqual(["Choose whether the template is archived."]);
    expect(messages(hrChecklistArchiveSchema, { archived: false, at: "now" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("hrChecklistTaskEditSchema needs at least one key and refuses 2026-02-30", () => {
    expect(messages(hrChecklistTaskEditSchema, {})).toEqual([EDIT]);
    expect(hrChecklistTaskEditSchema.parse({ assigneeId: OWNER_ID })).toEqual({ assigneeId: OWNER_ID });
    // null sends the task back to the HR queue.
    expect(hrChecklistTaskEditSchema.parse({ assigneeId: null })).toEqual({ assigneeId: null });
    expect(hrChecklistTaskEditSchema.parse({ dueDate: "2026-02-28" })).toEqual({ dueDate: "2026-02-28" });
    expect(hrChecklistTaskEditSchema.parse({ assigneeId: OWNER_ID, dueDate: "2028-02-29" })).toEqual({ assigneeId: OWNER_ID, dueDate: "2028-02-29" });
    for (const dueDate of ["2026-02-30", "2027-02-29", "2026-13-01", "2026-1-5", "05/01/2026", "2026-01-05T00:00:00Z", "", 20260105]) {
      expect(messages(hrChecklistTaskEditSchema, { dueDate }), String(dueDate)).toEqual([DATE]);
    }
    expect(messages(hrChecklistTaskEditSchema, { assigneeId: "" })).toEqual([PERSON]);
    expect(messages(hrChecklistTaskEditSchema, { assigneeId: 7 })).toEqual([PERSON]);
    expect(messages(hrChecklistTaskEditSchema, { dueDate: "2026-03-01", assigneeSource: "MANUAL" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("no issue message contains the input it refused", () => {
    const MARKER = "ZZMARKER4242";
    const cases: Array<[Schema, unknown]> = [
      [hrChecklistTemplateInputSchema, { ...VALID, kind: MARKER }],
      [hrChecklistTemplateInputSchema, { ...VALID, name: MARKER.repeat(8) }],
      [hrChecklistTemplateInputSchema, { ...VALID, name: 42 }],
      [hrChecklistTemplateInputSchema, { ...VALID, description: MARKER.repeat(30) }],
      [hrChecklistTemplateInputSchema, { ...VALID, tasks: MARKER }],
      [hrChecklistTemplateInputSchema, { ...VALID, [MARKER]: MARKER }],
      [hrChecklistTemplateInputSchema, withTask({ title: MARKER.repeat(11) })],
      [hrChecklistTemplateInputSchema, withTask({ description: MARKER.repeat(50) })],
      [hrChecklistTemplateInputSchema, withTask({ ownerRole: MARKER })],
      [hrChecklistTemplateInputSchema, withTask({ ownerUserId: MARKER.repeat(20) })],
      [hrChecklistTemplateInputSchema, withTask({ ownerRole: "MANAGER", ownerUserId: MARKER })],
      [hrChecklistTemplateInputSchema, withTask({ offsetDays: MARKER })],
      [hrChecklistTemplateInputSchema, withTask({ required: MARKER })],
      [hrChecklistTemplateInputSchema, withTask({ requiresDocumentTypeId: MARKER })],
      [hrChecklistTemplateInputSchema, withTask({ [MARKER]: MARKER })],
      [hrChecklistArchiveSchema, { archived: MARKER }],
      [hrChecklistStartSchema, { templateId: MARKER, subjectUserId: MARKER.repeat(20) }],
      [hrChecklistStartSchema, { templateId: TEMPLATE_ID, subjectUserId: "user-asha", [MARKER]: MARKER }],
      [hrChecklistCancelSchema, { reason: MARKER.repeat(50) }],
      [hrChecklistDoneSchema, { note: MARKER.repeat(50) }],
      [hrChecklistDoneSchema, { note: `${MARKER}‮` }],
      [hrChecklistNoteSchema, { note: MARKER.slice(0, 2) }],
      [hrChecklistNoteSchema, { note: MARKER, [MARKER]: MARKER }],
      [hrChecklistTaskEditSchema, { dueDate: MARKER }],
      [hrChecklistTaskEditSchema, { assigneeId: MARKER.repeat(20) }],
      [hrChecklistTaskEditSchema, { [MARKER]: MARKER }]
    ];
    for (const [schema, input] of cases) {
      const issues = refused(schema, input);
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) expect(issue.message, JSON.stringify(input).slice(0, 120)).not.toContain(MARKER);
    }
  });

  it("HR_CHECKLIST_LIVE_KINDS is ONBOARDING (4a), OFFBOARDING (phase 6) and PAYROLL (phase 7)", () => {
    expect([...HR_CHECKLIST_LIVE_KINDS]).toEqual(["ONBOARDING", "OFFBOARDING", "PAYROLL"]);
    // The schema carries all three kinds (D1); phases 6 and 7 widen the live list, not the enum.
    expect([...hrChecklistKinds]).toEqual(["ONBOARDING", "OFFBOARDING", "PAYROLL"]);
    expect(HR_CHECKLIST_KIND_LABELS).toEqual({ ONBOARDING: "Joining", OFFBOARDING: "Exit", PAYROLL: "Monthly payroll" });
    expect([...hrChecklistOwnerRoles]).toEqual(["HR", "IT", "MANAGER", "EMPLOYEE", "FINANCE", "ADMIN"]);
    expect(HR_CHECKLIST_OWNER_LABELS).toEqual({ HR: "HR", IT: "IT", MANAGER: "Their manager", EMPLOYEE: "The person", FINANCE: "Finance", ADMIN: "Admin" });
    expect([...hrChecklistRunStatuses]).toEqual(["OPEN", "DONE", "CANCELLED"]);
    expect([...hrChecklistTaskStatuses]).toEqual(["TODO", "DONE", "SKIPPED", "BLOCKED"]);
    // The template schema accepts every kind: the live gate is the API's (422 HR_CHECKLIST_KIND_UNAVAILABLE), so the
    // refusal is a fixed API error, not a validation message that would differ by phase.
    for (const kind of hrChecklistKinds) expect(hrChecklistTemplateInputSchema.parse({ ...VALID, kind }).kind).toBe(kind);
  });
});
