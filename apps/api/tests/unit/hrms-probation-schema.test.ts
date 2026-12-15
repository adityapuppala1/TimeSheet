/**
 * HRMS phase 5, Task 1: the shared probation review and extension contract (`@timesheet/shared`
 * hrms-probation.ts; spec 3.7; plan 5 D2-D6), the D4 omit entry, and the real seam of the parallel tasks
 * (services/hr-probation/probation-access.ts: D1, D5, D8).
 *
 * The shared package has no test runner, so the API tier pins it: the web validates with these same
 * schemas before sending and the API parses with them again (validate() discards its parse), so a rule
 * that drifts here drifts in both.
 *
 * Every refusal message is FIXED text that never quotes the input: a review's strengths and
 * improvements and an extension's reason are HR free text (D4), and an echo would carry them into
 * toasts, logs and audit rows. All data here is invented and masked.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import {
  HR_HIDDEN_CHARACTERS_MESSAGE,
  HR_PROBATION_CHECKPOINT_MAX_DAYS,
  HR_PROBATION_EXTEND_MAX_DAYS,
  HR_PROBATION_RATING_LABELS,
  HR_PROBATION_REASON_MAX,
  HR_PROBATION_REASON_MIN,
  HR_PROBATION_RECOMMENDATION_LABELS,
  HR_PROBATION_REVIEW_LEAD_DAYS,
  HR_PROBATION_REVIEW_STALE_DAYS,
  HR_PROBATION_REVIEW_TEXT_MAX,
  HR_UNKNOWN_KEY_MESSAGE,
  hrProbationExtensionRequestSchema,
  hrProbationRecommendations,
  hrProbationReviewLabel,
  hrProbationReviewSubmitSchema
} from "@timesheet/shared";

const gate = vi.hoisted(() => ({ core: true, probation: true, calls: [] as string[] }));

vi.mock("../../src/services/hrms-settings.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/hrms-settings.service.js")>();
  return {
    ...actual,
    isHrmsModuleOn: vi.fn(async (module: string) => {
      gate.calls.push(`module:${module}`);
      return gate.core;
    })
  };
});
vi.mock("../../src/services/probation.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/services/probation.service.js")>();
  return {
    ...actual,
    isProbationOn: vi.fn(async () => {
      gate.calls.push("probation");
      return gate.probation;
    })
  };
});

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { mayManageProbation, pendingProbationExtensionUserIds, probationNeedsRequest } = await import("../../src/services/hr-probation/probation-access.js");
const { emptyHrWorld, hrWorldClient } = await import("../helpers/hr-change-world.js");
const { runInTenant } = await import("../helpers/tenant-context.js");

const CHECKPOINT = "Choose a review from the list.";
const RATING = "Choose a rating from 1 to 5.";
const RECOMMENDATION = "Choose a recommendation.";
const TEXT = "Keep this to 2000 characters or fewer.";
const IMPROVE = "Say what needs to improve.";
const DATE = "Enter a real date.";
const REASON = "Give a reason of 3 to 500 characters.";

const REVIEW = { checkpointDays: 30, rating: 4, recommendation: "CONFIRM", strengths: "  Clear weekly notes  ", improvements: "  Ask for help sooner  " };
const EXTENSION = { endDate: "2027-07-31", reason: "  Needs more time on the payroll close  " };

type Schema = { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } };

function refused(schema: Schema, input: unknown) {
  const result = schema.safeParse(input);
  expect(result.success, JSON.stringify(input).slice(0, 200)).toBe(false);
  return result.error?.issues ?? [];
}

const messages = (schema: Schema, input: unknown) => refused(schema, input).map((i) => i.message);
const review = (over: Record<string, unknown>) => ({ ...REVIEW, ...over });
const extension = (over: Record<string, unknown>) => ({ ...EXTENSION, ...over });

describe("the shared probation contract", () => {
  it("hrProbationReviewSubmitSchema is strict, needs checkpointDays, rating and recommendation, and refuses 0, 6, 2.5 and '3'", () => {
    expect([HR_PROBATION_REVIEW_LEAD_DAYS, HR_PROBATION_REVIEW_STALE_DAYS]).toEqual([7, 30]);
    expect([HR_PROBATION_REVIEW_TEXT_MAX, HR_PROBATION_CHECKPOINT_MAX_DAYS]).toEqual([2000, 3650]);
    expect([HR_PROBATION_EXTEND_MAX_DAYS, HR_PROBATION_REASON_MIN, HR_PROBATION_REASON_MAX]).toEqual([366, 3, 500]);
    expect([...hrProbationRecommendations]).toEqual(["CONFIRM", "EXTEND", "TERMINATE"]);
    expect(HR_PROBATION_RECOMMENDATION_LABELS).toEqual({ CONFIRM: "Confirm their employment", EXTEND: "Extend the probation", TERMINATE: "End their employment" });
    expect(HR_PROBATION_RATING_LABELS).toEqual({
      1: "Well below expectations",
      2: "Below expectations",
      3: "Meets expectations",
      4: "Above expectations",
      5: "Well above expectations"
    });

    // Trimmed.
    expect(hrProbationReviewSubmitSchema.parse(REVIEW)).toEqual({
      checkpointDays: 30,
      rating: 4,
      recommendation: "CONFIRM",
      strengths: "Clear weekly notes",
      improvements: "Ask for help sooner"
    });
    // The text keys are optional (absent is null) and blank is null, never "".
    expect(hrProbationReviewSubmitSchema.parse({ checkpointDays: 30, rating: 3, recommendation: "CONFIRM" })).toEqual({
      checkpointDays: 30,
      rating: 3,
      recommendation: "CONFIRM",
      strengths: null,
      improvements: null
    });
    expect(hrProbationReviewSubmitSchema.parse(review({ strengths: "   ", improvements: null }))).toMatchObject({ strengths: null, improvements: null });
    for (const key of ["checkpointDays", "rating", "recommendation"]) {
      const input: Record<string, unknown> = { ...REVIEW };
      delete input[key];
      expect(messages(hrProbationReviewSubmitSchema, input), key).toEqual([{ checkpointDays: CHECKPOINT, rating: RATING, recommendation: RECOMMENDATION }[key]]);
    }

    // The rating: a whole number 1-5, from a number only (no coerce).
    for (const rating of [1, 2, 3, 4, 5]) expect(hrProbationReviewSubmitSchema.parse(review({ rating })).rating).toBe(rating);
    for (const rating of [0, 6, 2.5, "3", null, -1, Number.NaN]) {
      expect(messages(hrProbationReviewSubmitSchema, review({ rating })), String(rating)).toEqual([RATING]);
    }
    // The checkpoint: a whole number of days 1-3650, from a number only.
    expect(hrProbationReviewSubmitSchema.parse(review({ checkpointDays: 1 })).checkpointDays).toBe(1);
    expect(hrProbationReviewSubmitSchema.parse(review({ checkpointDays: 3650 })).checkpointDays).toBe(3650);
    for (const checkpointDays of [0, 3651, 30.5, "30", null, -30]) {
      expect(messages(hrProbationReviewSubmitSchema, review({ checkpointDays })), String(checkpointDays)).toEqual([CHECKPOINT]);
    }
    // The recommendation: from the list only.
    for (const recommendation of hrProbationRecommendations) {
      expect(hrProbationReviewSubmitSchema.parse(review({ recommendation })).recommendation).toBe(recommendation);
    }
    for (const recommendation of ["confirm", "PROMOTE", "", null, 1]) {
      expect(messages(hrProbationReviewSubmitSchema, review({ recommendation })), String(recommendation)).toEqual([RECOMMENDATION]);
    }

    // Strict: an extra key (a reviewer, a status, an org id, a user id) is refused with the fixed message.
    for (const extra of [{ reviewerId: "user-hr" }, { status: "SUBMITTED" }, { orgId: "org-evil" }, { userId: "user-asha" }, { final: true }]) {
      expect(messages(hrProbationReviewSubmitSchema, { ...REVIEW, ...extra }), Object.keys(extra)[0]).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    }
  });

  it("improvements is required for EXTEND and TERMINATE and optional for CONFIRM; 2001 characters are refused", () => {
    for (const recommendation of ["EXTEND", "TERMINATE"]) {
      expect(messages(hrProbationReviewSubmitSchema, review({ recommendation, improvements: null })), recommendation).toEqual([IMPROVE]);
      expect(messages(hrProbationReviewSubmitSchema, review({ recommendation, improvements: "   " })), recommendation).toEqual([IMPROVE]);
      const input: Record<string, unknown> = { ...REVIEW, recommendation };
      delete input.improvements;
      expect(messages(hrProbationReviewSubmitSchema, input), recommendation).toEqual([IMPROVE]);
      expect(hrProbationReviewSubmitSchema.parse(review({ recommendation })).improvements).toBe("Ask for help sooner");
    }
    expect(hrProbationReviewSubmitSchema.parse(review({ recommendation: "CONFIRM", improvements: null })).improvements).toBeNull();
    // The "required" issue sits on the improvements field, so the form can show it there.
    const issue = hrProbationReviewSubmitSchema.safeParse(review({ recommendation: "EXTEND", improvements: null })).error?.issues[0];
    expect(issue?.path).toEqual(["improvements"]);

    // At most 2000 characters each, after trimming.
    for (const key of ["strengths", "improvements"]) {
      expect(hrProbationReviewSubmitSchema.parse(review({ [key]: "x".repeat(2000) }))[key as "strengths"]).toHaveLength(2000);
      expect(hrProbationReviewSubmitSchema.parse(review({ [key]: ` ${"x".repeat(2000)} ` }))[key as "strengths"]).toHaveLength(2000);
      expect(messages(hrProbationReviewSubmitSchema, review({ [key]: "x".repeat(2001) })), key).toEqual([TEXT]);
      expect(messages(hrProbationReviewSubmitSchema, review({ [key]: 42 })), key).toEqual([TEXT]);
    }
    // A too-long improvements text on an EXTEND is one issue (too long), not two.
    expect(messages(hrProbationReviewSubmitSchema, review({ recommendation: "EXTEND", improvements: "x".repeat(2001) }))).toEqual([TEXT]);
  });

  it("hrProbationExtensionRequestSchema refuses 2027-02-30 and a 2-character or 501-character reason", () => {
    expect(hrProbationExtensionRequestSchema.parse(EXTENSION)).toEqual({ endDate: "2027-07-31", reason: "Needs more time on the payroll close" });
    expect(hrProbationExtensionRequestSchema.parse(extension({ endDate: "2028-02-29" })).endDate).toBe("2028-02-29");
    for (const endDate of ["2027-02-30", "2027-02-29", "2027-13-01", "2027-1-5", "31/07/2027", "2027-07-31T00:00:00Z", "", 20270731, null]) {
      expect(messages(hrProbationExtensionRequestSchema, extension({ endDate })), String(endDate)).toEqual([DATE]);
    }
    // The reason: 3-500 after trimming (the engine's limits).
    expect(hrProbationExtensionRequestSchema.parse(extension({ reason: " abc " })).reason).toBe("abc");
    expect(hrProbationExtensionRequestSchema.parse(extension({ reason: "x".repeat(500) })).reason).toHaveLength(500);
    for (const reason of ["ab", "  ab  ", "x".repeat(501), "", null, 42]) {
      expect(messages(hrProbationExtensionRequestSchema, extension({ reason })), String(reason).slice(0, 20)).toEqual([REASON]);
    }
    for (const key of ["endDate", "reason"]) {
      const input: Record<string, unknown> = { ...EXTENSION };
      delete input[key];
      expect(messages(hrProbationExtensionRequestSchema, input), key).toEqual([key === "endDate" ? DATE : REASON]);
    }
    // Strict: no subject, no months, no kind in the body (the route names the person).
    for (const extra of [{ userId: "user-asha" }, { months: 3 }, { kind: "PROBATION_TERMINATE" }]) {
      expect(messages(hrProbationExtensionRequestSchema, { ...EXTENSION, ...extra }), Object.keys(extra)[0]).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    }
  });

  it("refuses hidden formatting in strengths, improvements and the reason", () => {
    // The 3b rule: control, bidi, zero-width space and BOM characters; ZWNJ/ZWJ (Indic scripts) stay.
    for (const ch of ["\u0000", "\u001b", "‮", "⁦", "​", " ", "﻿"]) {
      const code = ch.charCodeAt(0).toString(16);
      expect(messages(hrProbationReviewSubmitSchema, review({ strengths: `Clear${ch} notes` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrProbationReviewSubmitSchema, review({ improvements: `Ask${ch} sooner` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrProbationReviewSubmitSchema, review({ recommendation: "EXTEND", improvements: `Ask${ch} sooner` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrProbationExtensionRequestSchema, extension({ reason: `More${ch} time` })), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
    }
    // Other scripts with their joiners are ordinary text.
    expect(hrProbationReviewSubmitSchema.parse(review({ strengths: "क्‍ष र्‌य" })).strengths).toBe("क्‍ष र्‌य");
  });

  it("no issue message contains the input it refused", () => {
    const MARKER = "ZZMARKER4242";
    const cases: Array<[Schema, unknown]> = [
      [hrProbationReviewSubmitSchema, review({ checkpointDays: MARKER })],
      [hrProbationReviewSubmitSchema, review({ rating: MARKER })],
      [hrProbationReviewSubmitSchema, review({ recommendation: MARKER })],
      [hrProbationReviewSubmitSchema, review({ strengths: MARKER.repeat(170) })],
      [hrProbationReviewSubmitSchema, review({ improvements: MARKER.repeat(170) })],
      [hrProbationReviewSubmitSchema, review({ strengths: `${MARKER}‮` })],
      [hrProbationReviewSubmitSchema, review({ recommendation: "TERMINATE", improvements: null, strengths: MARKER })],
      [hrProbationReviewSubmitSchema, { ...REVIEW, [MARKER]: MARKER }],
      [hrProbationExtensionRequestSchema, extension({ endDate: MARKER })],
      [hrProbationExtensionRequestSchema, extension({ reason: MARKER.repeat(42) })],
      [hrProbationExtensionRequestSchema, extension({ reason: `${MARKER}\u0000` })],
      [hrProbationExtensionRequestSchema, { ...EXTENSION, [MARKER]: MARKER }]
    ];
    for (const [schema, input] of cases) {
      const issues = refused(schema, input);
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) expect(issue.message, JSON.stringify(input).slice(0, 120)).not.toContain(MARKER);
    }
  });

  it("hrProbationReviewLabel says '30-day review' and 'final review'", () => {
    expect(hrProbationReviewLabel(30, false)).toBe("30-day review");
    expect(hrProbationReviewLabel(60, false)).toBe("60-day review");
    expect(hrProbationReviewLabel(1, false)).toBe("1-day review");
    // The final review is named by what it is, whatever its day count (D2: days(joinDate, endDate)).
    expect(hrProbationReviewLabel(89, true)).toBe("final review");
    expect(hrProbationReviewLabel(30, true)).toBe("final review");
  });
});

describe("the D4 omit entry and the probation-access seam", () => {
  beforeEach(() => {
    gate.core = true;
    gate.probation = true;
    gate.calls = [];
  });

  it("TENANT_CLIENT_OMIT omits HrProbationReview.strengths and improvements (D4)", () => {
    const omit = (TENANT_CLIENT_OMIT as Record<string, Record<string, boolean>>).hrProbationReview;
    expect(omit).toEqual({ strengths: true, improvements: true });
  });

  it("mayManageProbation: SUPER_ADMIN and ADMIN by role; HR and HR_ADMIN only through hr:manage; MANAGER, EMPLOYEE and a role named 'hr' never", () => {
    // The two admin roles keep the access they had (C5: "ADMIN/SUPER_ADMIN as today"), with no hr:* key.
    expect(mayManageProbation({ role: "SUPER_ADMIN", permissions: [] })).toBe(true);
    expect(mayManageProbation({ role: "ADMIN", permissions: [] })).toBe(true);
    // HR and HR_ADMIN qualify by their key, never by name.
    expect(mayManageProbation({ role: "HR", permissions: ["hr:view", "hr:manage"] })).toBe(true);
    expect(mayManageProbation({ role: "HR_ADMIN", permissions: ["hr:view", "hr:manage", "hr:approve"] })).toBe(true);
    expect(mayManageProbation({ role: "HR", permissions: ["hr:view"] })).toBe(false);
    expect(mayManageProbation({ role: "HR_ADMIN", permissions: ["hr:approve", "hr:view"] })).toBe(false);
    // A custom role granted hr:manage qualifies.
    expect(mayManageProbation({ role: "PEOPLE_OPS", permissions: ["hr:manage"] })).toBe(true);
    // Everyone else never: MANAGER and TEAM_LEAD act on reviews by assignment (D3), not here.
    for (const role of ["MANAGER", "TEAM_LEAD", "EMPLOYEE", "hr", "admin", "super_admin", ""]) {
      expect(mayManageProbation({ role, permissions: [] }), role).toBe(false);
    }
    // A key that only looks like hr:manage is not it.
    expect(mayManageProbation({ role: "EMPLOYEE", permissions: ["HR:MANAGE", "hr:manage ", "hr:manager"] })).toBe(false);
  });

  it("probationNeedsRequest is People (HR) core AND probation on, and reads core first", async () => {
    expect(await probationNeedsRequest()).toBe(true);
    expect(gate.calls).toEqual(["module:core", "probation"]);
    gate.calls = [];
    gate.probation = false;
    expect(await probationNeedsRequest()).toBe(false);
    gate.calls = [];
    gate.core = false;
    gate.probation = true;
    expect(await probationNeedsRequest()).toBe(false);
    // Core off answers without asking probation.
    expect(gate.calls).toEqual(["module:core"]);
  });

  it("pendingProbationExtensionUserIds counts PENDING unexpired PROBATION_EXTEND rows only (not PROFILE_SENSITIVE, not EXPIRED, not past expiresAt)", async () => {
    const world = emptyHrWorld();
    const { client, calls } = hrWorldClient(world);
    const now = new Date("2027-03-01T09:00:00Z");
    const later = new Date("2027-03-15T09:00:00Z");
    const earlier = new Date("2027-02-28T09:00:00Z");
    const request = (subjectUserId: string, over: Record<string, unknown>) =>
      world.hrChangeRequest.push({
        id: `req-${world.hrChangeRequest.length + 1}`,
        kind: "PROBATION_EXTEND",
        subjectUserId,
        field: "probationEndDate",
        status: "PENDING",
        expiresAt: later,
        createdAt: earlier,
        ...over
      });
    request("user-asha", {});
    request("user-ravi", { kind: "PROFILE_SENSITIVE", field: "pan" });
    request("user-meera", { status: "EXPIRED" });
    request("user-meera", { status: "APPROVED" });
    request("user-meera", { status: "REJECTED" });
    request("user-meera", { status: "CANCELLED" });
    request("user-kiran", { expiresAt: earlier });
    request("user-kiran", { expiresAt: now });
    request("user-dev", { kind: "PROBATION_TERMINATE", field: "-" });
    request("user-outside", {});

    const ids = ["user-asha", "user-ravi", "user-meera", "user-kiran", "user-dev"];
    const found = await runInTenant(client as unknown as PrismaClient, () => pendingProbationExtensionUserIds(ids, undefined, now));
    expect([...found]).toEqual(["user-asha"]);
    // One query, whatever the list's length.
    expect(calls.filter((c) => c === "hrChangeRequest.findMany")).toHaveLength(1);

    // Through a transaction client (D8's confirm reads it under its lock): the same answer, through that client.
    const viaTx = await runInTenant(emptyHrWorldClient(), () =>
      client.$transaction((tx: unknown) => pendingProbationExtensionUserIds(["user-asha", "user-outside"], tx as never, now))
    );
    expect([...viaTx].sort()).toEqual(["user-asha", "user-outside"]);

    // No ids: no query at all.
    const before = calls.length;
    expect((await runInTenant(client as unknown as PrismaClient, () => pendingProbationExtensionUserIds([], undefined, now))).size).toBe(0);
    expect(calls.length).toBe(before);

    // `now` defaults to the clock: a request that expires in the future still counts.
    world.hrChangeRequest.push({ id: "req-future", kind: "PROBATION_EXTEND", subjectUserId: "user-ravi", field: "probationEndDate", status: "PENDING", expiresAt: new Date(Date.now() + 86_400_000) });
    expect([...(await runInTenant(client as unknown as PrismaClient, () => pendingProbationExtensionUserIds(["user-ravi"])))]).toEqual(["user-ravi"]);
  });
});

/** A client over an empty world: proves the `db` argument, not the tenant's prisma, answered. */
function emptyHrWorldClient(): PrismaClient {
  return hrWorldClient(emptyHrWorld()).client as unknown as PrismaClient;
}
