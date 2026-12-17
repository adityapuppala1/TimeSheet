/**
 * HRMS phase 3b, Task 1: the shared policy library contract (`@timesheet/shared` hrms-policies.ts;
 * spec 3.5, 7; plan 3b D3, D5, D6, D7).
 *
 * The shared package has no test runner, so the API tier pins it: the web validates with these same
 * schemas before sending and the API parses with them again (validate() discards its parse), so a rule
 * that drifts here drifts in both.
 *
 * Every refusal message is FIXED text that never quotes the input: a policy title or a notice echoed
 * back would carry whatever a user typed into toasts, logs and audit rows. All data here is invented.
 */
import { describe, expect, it } from "vitest";
import {
  HR_POLICY_TEXT_MAX,
  HR_POLICY_TITLE_MAX,
  HR_POLICY_TITLE_MIN,
  HR_PRIVACY_NOTICE_BODY_MAX,
  HR_PRIVACY_NOTICE_BODY_MIN,
  HR_PRIVACY_NOTICE_STARTER,
  HR_PRIVACY_NOTICE_TITLE,
  HR_HIDDEN_CHARACTERS_MESSAGE,
  HR_UNKNOWN_KEY_MESSAGE,
  hasHiddenFormatting,
  hrPolicyAcceptSchema,
  hrPolicyArchiveSchema,
  hrPolicyInputSchema,
  hrPolicyVersionFieldsSchema,
  hrPrivacyNoticeInputSchema
} from "@timesheet/shared";

const SITE_A = "3f2b8c1e-6d4a-4f7b-9c2e-1a5d7e9f0b3c";
const SITE_B = "8a1d2c3b-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const VERSION_ID = "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f";

const VALID_POLICY = {
  title: "  Code of conduct  ",
  description: "  How we work together.  ",
  scope: { employmentTypes: ["FULL_TIME", "INTERN"], siteIds: [SITE_A] }
};

type Schema = { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } };

function refused(schema: Schema, input: unknown) {
  const result = schema.safeParse(input);
  expect(result.success, JSON.stringify(input)).toBe(false);
  return result.error?.issues ?? [];
}

const messages = (schema: Schema, input: unknown) => refused(schema, input).map((i) => i.message);

describe("the shared policy contract", () => {
  it("hrPolicyInputSchema is strict, trims, turns '' into null and refuses duplicate or unknown employment types and non-UUID sites", () => {
    expect([HR_POLICY_TITLE_MIN, HR_POLICY_TITLE_MAX, HR_POLICY_TEXT_MAX]).toEqual([3, 120, 300]);
    expect(hrPolicyInputSchema.parse(VALID_POLICY)).toEqual({
      title: "Code of conduct",
      description: "How we work together.",
      scope: { employmentTypes: ["FULL_TIME", "INTERN"], siteIds: [SITE_A] }
    });
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, description: "   " })).toMatchObject({ description: null });
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, description: null })).toMatchObject({ description: null });
    // Empty lists = everyone on that axis (D6).
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, scope: { employmentTypes: [], siteIds: [] } }).scope).toEqual({ employmentTypes: [], siteIds: [] });

    // Strict at both levels: an extra key (an org id, a version) is refused with the fixed message.
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, orgId: "org-evil" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, scope: { ...VALID_POLICY.scope, genders: [] } })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    // Every key is required.
    refused(hrPolicyInputSchema, { title: "Code of conduct", scope: VALID_POLICY.scope });
    refused(hrPolicyInputSchema, { title: "Code of conduct", description: null });

    // Title 3-120 after trimming.
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, title: "  ab  " })).toEqual(["Enter a title of 3 to 120 characters."]);
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, title: "x".repeat(121) })).toEqual(["Enter a title of 3 to 120 characters."]);
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, title: "x".repeat(120) }).title).toHaveLength(120);
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, description: "x".repeat(301) })).toEqual(["Enter a description of at most 300 characters."]);

    // Employment types: from the four keys, each once.
    const TYPES = "Choose employment types from the list.";
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: ["FULL_TIME", "FULL_TIME"], siteIds: [] } })).toEqual([TYPES]);
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: ["VOLUNTEER"], siteIds: [] } })).toEqual([TYPES]);
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: "FULL_TIME", siteIds: [] } })).toEqual([TYPES]);
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, scope: { employmentTypes: ["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"], siteIds: [] } }).scope.employmentTypes).toHaveLength(4);

    // Sites: unique UUIDs, at most 50.
    const SITES = "Choose work sites from the list.";
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: [], siteIds: ["site-1"] } })).toEqual([SITES]);
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: [], siteIds: [SITE_A, SITE_A.toUpperCase()] } })).toEqual([SITES]);
    const many = Array.from({ length: 51 }, (_, i) => `3f2b8c1e-6d4a-4f7b-9c2e-${String(i).padStart(12, "0")}`);
    expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: [], siteIds: many } })).toEqual([SITES]);
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, scope: { employmentTypes: [], siteIds: many.slice(0, 50) } }).scope.siteIds).toHaveLength(50);
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, scope: { employmentTypes: [], siteIds: [SITE_A, SITE_B] } }).scope.siteIds).toEqual([SITE_A, SITE_B]);
    // Stored lower-cased, so a scope is canonical whatever case the client sent.
    expect(hrPolicyInputSchema.parse({ ...VALID_POLICY, scope: { employmentTypes: [], siteIds: [SITE_A.toUpperCase(), SITE_B] } }).scope.siteIds).toEqual([SITE_A, SITE_B]);

    // The version fields (multipart text) and the archive switch are strict too.
    expect(hrPolicyVersionFieldsSchema.parse({})).toEqual({});
    expect(hrPolicyVersionFieldsSchema.parse({ changeNote: "  Updated the leave section.  " })).toEqual({ changeNote: "Updated the leave section." });
    expect(hrPolicyVersionFieldsSchema.parse({ changeNote: "   " }).changeNote).toBeUndefined();
    expect(messages(hrPolicyVersionFieldsSchema, { changeNote: "x".repeat(301) })).toEqual(["Enter a change note of at most 300 characters."]);
    expect(messages(hrPolicyVersionFieldsSchema, { changeNote: "ok", typeId: SITE_A })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    expect(hrPolicyArchiveSchema.parse({ archived: true })).toEqual({ archived: true });
    refused(hrPolicyArchiveSchema, { archived: "true" });
    expect(messages(hrPolicyArchiveSchema, { archived: false, at: "now" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("hrPrivacyNoticeInputSchema refuses 49 characters and 20 001, and accepts 50 after trimming", () => {
    expect([HR_PRIVACY_NOTICE_BODY_MIN, HR_PRIVACY_NOTICE_BODY_MAX]).toEqual([50, 20_000]);
    expect(HR_PRIVACY_NOTICE_TITLE).toBe("HR privacy notice");
    const BODY = "Enter a privacy notice of 50 to 20,000 characters.";
    expect(messages(hrPrivacyNoticeInputSchema, { body: "x".repeat(49), changeNote: null })).toEqual([BODY]);
    expect(messages(hrPrivacyNoticeInputSchema, { body: `   ${"x".repeat(49)}   `, changeNote: null })).toEqual([BODY]);
    expect(messages(hrPrivacyNoticeInputSchema, { body: "x".repeat(20_001), changeNote: null })).toEqual([BODY]);
    expect(hrPrivacyNoticeInputSchema.parse({ body: `  ${"x".repeat(50)}  `, changeNote: null })).toEqual({ body: "x".repeat(50), changeNote: null });
    expect(hrPrivacyNoticeInputSchema.parse({ body: "x".repeat(20_000), changeNote: "  First notice.  " })).toEqual({ body: "x".repeat(20_000), changeNote: "First notice." });
    expect(hrPrivacyNoticeInputSchema.parse({ body: "x".repeat(50), changeNote: "  " }).changeNote).toBeNull();
    expect(messages(hrPrivacyNoticeInputSchema, { body: "x".repeat(50), changeNote: "x".repeat(301) })).toEqual(["Enter a change note of at most 300 characters."]);
    expect(messages(hrPrivacyNoticeInputSchema, { body: "x".repeat(50), changeNote: null, title: "Mine" })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
    // Plain text, not markup: the body is stored as typed (the web renders it as text).
    const markup = `<script>alert(1)</script> ${"x".repeat(50)}`;
    expect(hrPrivacyNoticeInputSchema.parse({ body: markup, changeNote: null }).body).toBe(markup);
  });

  it("the notice body, titles, descriptions and change notes refuse hidden control and bidi characters; tab, LF and CR stay", () => {
    expect(HR_HIDDEN_CHARACTERS_MESSAGE).toBe("Remove hidden formatting characters from the text.");
    const body = (inner: string) => `Test notice ${inner} ${"x".repeat(50)}`;
    const hidden = [0x00, 0x07, 0x0b, 0x0c, 0x1b, 0x1f, 0x7f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
      // Zero-width space and the LRM / RLM marks, the Arabic letter mark, the line and paragraph separators, the BOM.
      0x200b, 0x200e, 0x200f, 0x061c, 0x2028, 0x2029, 0xfeff].map((code) => String.fromCharCode(code));
    expect(new Set(hidden).size).toBe(23);
    for (const ch of hidden) {
      const code = ch.charCodeAt(0).toString(16);
      expect(hasHiddenFormatting(`a${ch}b`), code).toBe(true);
      expect(messages(hrPrivacyNoticeInputSchema, { body: body(ch), changeNote: null }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPrivacyNoticeInputSchema, { body: body(""), changeNote: `Fix${ch}ed` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, title: `Code${ch}of conduct` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPolicyInputSchema, { ...VALID_POLICY, description: `How we${ch} work` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
      expect(messages(hrPolicyVersionFieldsSchema, { changeNote: `New${ch} rules` }), code).toEqual([HR_HIDDEN_CHARACTERS_MESSAGE]);
    }
    // Tab, line feed and carriage return are ordinary text; so are accents, other scripts and emoji.
    const kept = body("Line one\tTabbed\r\nLine two \u00e9 \u0939\u093f \ud83d\ude00 \u2010 \u2030 \u061b \ufefe zero-width-free");
    expect(hasHiddenFormatting(kept)).toBe(false);
    expect(hrPrivacyNoticeInputSchema.parse({ body: kept, changeNote: null }).body).toBe(kept);
    expect(hasHiddenFormatting(HR_PRIVACY_NOTICE_STARTER)).toBe(false);
    // Indic conjunct control: the zero-width non-joiner and joiner spell real words (and join emoji), so they stay.
    const indic = body("क्‍ष र्‌य 👨‍💻");
    expect(hasHiddenFormatting(indic)).toBe(false);
    expect(hrPrivacyNoticeInputSchema.parse({ body: indic, changeNote: null }).body).toBe(indic);
  });

  it("hrPolicyAcceptSchema refuses a non-UUID and an unknown key with HR_UNKNOWN_KEY_MESSAGE", () => {
    expect(hrPolicyAcceptSchema.parse({ versionId: VERSION_ID })).toEqual({ versionId: VERSION_ID });
    const STALE = "This policy version is not valid. Reload the page.";
    expect(messages(hrPolicyAcceptSchema, { versionId: "v1" })).toEqual([STALE]);
    expect(messages(hrPolicyAcceptSchema, {})).toEqual([STALE]);
    expect(messages(hrPolicyAcceptSchema, { versionId: VERSION_ID, userId: SITE_A })).toEqual([HR_UNKNOWN_KEY_MESSAGE]);
  });

  it("no issue message contains the input it refused", () => {
    const MARKER = "ZZMARKER4242";
    const cases: Array<[Schema, unknown]> = [
      [hrPolicyInputSchema, { ...VALID_POLICY, title: MARKER.repeat(11) }],
      [hrPolicyInputSchema, { ...VALID_POLICY, title: 42 }],
      [hrPolicyInputSchema, { ...VALID_POLICY, description: MARKER.repeat(30) }],
      [hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: [MARKER], siteIds: [] } }],
      [hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: [], siteIds: [MARKER] } }],
      [hrPolicyInputSchema, { ...VALID_POLICY, scope: { employmentTypes: [], siteIds: [], [MARKER]: MARKER } }],
      [hrPolicyInputSchema, { ...VALID_POLICY, scope: MARKER }],
      [hrPolicyInputSchema, { ...VALID_POLICY, [MARKER]: MARKER }],
      [hrPolicyVersionFieldsSchema, { changeNote: MARKER.repeat(30) }],
      [hrPolicyVersionFieldsSchema, { [MARKER]: MARKER }],
      [hrPrivacyNoticeInputSchema, { body: MARKER, changeNote: null }],
      [hrPrivacyNoticeInputSchema, { body: MARKER.repeat(2000), changeNote: null }],
      [hrPrivacyNoticeInputSchema, { body: MARKER.repeat(10), changeNote: MARKER.repeat(30) }],
      [hrPrivacyNoticeInputSchema, { body: MARKER.repeat(10), changeNote: null, [MARKER]: MARKER }],
      [hrPolicyAcceptSchema, { versionId: MARKER }],
      [hrPolicyAcceptSchema, { versionId: VERSION_ID, [MARKER]: MARKER }],
      [hrPolicyArchiveSchema, { archived: MARKER }],
      [hrPolicyArchiveSchema, { archived: true, [MARKER]: MARKER }]
    ];
    for (const [schema, input] of cases) {
      const issues = refused(schema, input);
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) expect(issue.message, JSON.stringify(input).slice(0, 120)).not.toContain(MARKER);
    }
  });

  it("HR_PRIVACY_NOTICE_STARTER is between the body limits and contains no real company name or address", () => {
    const body = HR_PRIVACY_NOTICE_STARTER;
    expect(body.trim()).toBe(body);
    expect(body.length).toBeGreaterThanOrEqual(HR_PRIVACY_NOTICE_BODY_MIN);
    expect(body.length).toBeLessThanOrEqual(HR_PRIVACY_NOTICE_BODY_MAX);
    // It parses as a notice as it stands, so the editor can publish an edited copy without surprises.
    expect(hrPrivacyNoticeInputSchema.parse({ body, changeNote: null }).body).toBe(body);
    // A draft with [bracketed] placeholders for the owner's facts, never real ones.
    for (const placeholder of ["[Company legal name]", "[grievance officer"]) expect(body.toLowerCase()).toContain(placeholder.toLowerCase());
    expect(body).toMatch(/counsel/i);
    expect(body).not.toMatch(/\bHICS\b|TimeSphere|Pvt\b|Ltd\b|Limited|\bInc\b|LLP|@|https?:|www\.|\b\d{6}\b|\+\d/i);
    // Plain text: no markup a renderer could take for HTML or Markdown headings.
    expect(body).not.toMatch(/<[a-z!/]|^#/im);
  });
});
