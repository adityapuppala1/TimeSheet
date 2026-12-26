/**
 * HR policies, item 7: "Draft from a document (AI)" on Import & export.
 *
 *   POST /api/attendance/transfer/policy/ai-draft   multipart: file (PDF, DOCX, TXT, MD), mode (quick | careful)
 *
 * A super admin uploads the company's policy document; the workspace AI drafts the existing
 * `timesphere-hr-policy` file from it (data-transfer.service.ts#exportPolicy's shape), with the
 * sentence each value came from. NOTHING IS WRITTEN HERE: the draft is run through the policy
 * preview as a dry run so schema problems show early, and the admin applies it later through the
 * existing preview → apply routes after checking it. The design: docs/superpowers/specs/2026-12-13-ai-policy-import-design.md.
 *
 * GATES, in order: super admin; the plan's attendance, leave management and HR policy capabilities;
 * the workspace AI (master switch, the plan's AI budget ceiling, a provider —
 * ai.service.ts#assertHrPolicyDraftAiReady). The route runs them (assertPolicyDraftAllowed) BEFORE
 * multer buffers the upload, so a tenant without the plan or the AI never has a 15 MB body read;
 * draftPolicyFromDocument runs them again as the second layer before the file is parsed. The mode is
 * in the multipart body, so it can only be checked after multer.
 *
 * NEW TYPES ONLY get defaults: the model never fills colour, enabled or sortOrder, and the import
 * needs them to create a type. fillNewTypeDefaults (hr-policy-ai-draft.ts) adds them to codes this
 * workspace does not have yet and leaves them out for codes it has, so applying the draft never
 * recolours, switches on or reorders an existing type. The preview below is of that draft.
 *
 * A CLIENT THAT HAS GONE (closed the dialog, lost the connection) stops the reading before the next
 * AI call: the route passes an AbortSignal tied to the response closing early.
 *
 * NEVER STORED: the file and its text live only for this request. The AI usage log gets counts, and
 * the audit row (attendance.policy_ai_drafted) gets the mode, the file type, its size, the number of
 * readings and counts: no text and no file name.
 *
 * The checks on what the model returns (sanitising, quotes, dates, merging) are pure and live in
 * hr-policy-ai-draft.ts.
 */
import path from "node:path";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { assertHrPolicyDraftAiReady, draftHrPolicyChunk } from "./ai.service.js";
import { getAttendanceEntitlements } from "./attendance-settings.service.js";
import { audit } from "./audit.service.js";
import { assertTransferRole, transferPolicy, type TransferResult } from "./data-transfer.service.js";
import { POLICY_DRAFT_MAX_CHUNKS } from "./hr-policy-ai-draft-prompt.js";
import {
  buildDraft,
  fillNewTypeDefaults,
  mergeReadings,
  missingFromDraft,
  normaliseForMatch,
  sanitiseAiOutput,
  splitIntoChunks,
  verifyReading,
  type DraftConflict,
  type DraftSource,
  type PolicyDraft,
  type VerifiedReading
} from "./hr-policy-ai-draft.js";
import { extractRequirementsImportText } from "./requirements-doc-import.service.js";
import { assertUploadIsClean } from "./virus-scan.service.js";

export const POLICY_DRAFT_MODES = ["quick", "careful"] as const;
export type PolicyDraftMode = (typeof POLICY_DRAFT_MODES)[number];

export const SCANNED_MESSAGE = "This file has no readable text (it may be a scanned image). Upload a text-based PDF or a Word file.";
export const TOO_LONG_MESSAGE = "This document is too long to read in one go. Split it into smaller files (for example leave rules and holidays separately).";

/** Fewer visible characters than this is a scan's page numbers, not a policy. */
const MIN_READABLE_CHARS = 20;
const MAX_WARNINGS = 200;

export interface PolicyAiDraftResponse {
  mode: PolicyDraftMode;
  /** The policy file to check, edit and then send to POST /policy/preview and /policy/apply. */
  draft: PolicyDraft;
  /**
   * One per value in the draft. `status`: "confirmed" (the quote is in the document and states the
   * value), "inferred" (the quote is in the document but the value is a reading of it) or
   * "unconfirmed" (no quote, or one not in the document). `confirmed` is status === "confirmed".
   */
  sources: DraftSource[];
  /** What the document does not state, including "<holiday>: date not stated". */
  notFound: string[];
  /** Parts of a long document that gave different values for the same field. */
  conflicts: DraftConflict[];
  warnings: string[];
  /** The policy dry run of `draft` (dryRun: true, nothing written). */
  preview: TransferResult;
  /** How many readings the document took (1 to POLICY_DRAFT_MAX_CHUNKS). */
  chunks: number;
  /** Always false: a long document is read in parts, never cut. */
  truncated: false;
}

export const CANCELLED_MESSAGE = "The draft was cancelled.";

async function assertDraftEntitled() {
  const e = await getAttendanceEntitlements();
  if (!e.attendanceEnabled) throw new AppError(403, "Attendance is not included in this plan.");
  if (!e.leaveManagementEnabled) throw new AppError(403, "Leave management is not included in this plan.");
  if (!e.hrPoliciesEnabled) throw new AppError(403, "HR policies are not included in this plan.");
  return e;
}

/** Holidays one part could not date but another part did are not "not found". */
function notFoundFor(readings: readonly VerifiedReading[], draft: PolicyDraft, parts: number): string[] {
  const dated = new Set(draft.holidayCalendars.flatMap((c) => c.holidays.map((h) => h.name.toLowerCase())));
  const dates = readings.flatMap((r) => r.datesNotStated).filter((line) => !dated.has(line.replace(/: date not stated$/, "").toLowerCase()));
  // One reading: the model saw the whole document, so its own list stands. Several: each list only
  // describes its part, so the usual items are checked against the merged draft instead.
  const listed = parts === 1 ? (readings[0]?.notFound ?? []) : missingFromDraft(draft);
  const seen = new Set<string>();
  return [...listed, ...dates].filter((line) => {
    const key = line.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Role, plan and workspace AI. The route calls this BEFORE multer reads the upload; the service calls
 * it again before parsing. Returns the plan's entitlements.
 */
export async function assertPolicyDraftAllowed(actor: { role: string }) {
  assertTransferRole(actor);
  const entitled = await assertDraftEntitled();
  await assertHrPolicyDraftAiReady();
  return entitled;
}

export async function draftPolicyFromDocument(
  actor: { id: string; role: string },
  file: { buffer: Buffer; originalname: string; size?: number } | undefined,
  mode: PolicyDraftMode,
  options: { signal?: AbortSignal } = {}
): Promise<PolicyAiDraftResponse> {
  const entitled = await assertPolicyDraftAllowed(actor);
  if (!file?.buffer) throw new AppError(422, "No file provided");
  const stopIfGone = () => {
    // 499: nobody is listening any more; nothing was drafted, audited or spent past this point.
    if (options.signal?.aborted) throw new AppError(499, CANCELLED_MESSAGE);
  };

  // Scanned before a parser reads it, even though it is not stored here.
  await assertUploadIsClean(file.buffer, file.originalname);
  const { text } = await extractRequirementsImportText(file);
  const clean = text.replace(/\r\n?/g, "\n");
  if (clean.replace(/\s/g, "").length < MIN_READABLE_CHARS) throw new AppError(422, SCANNED_MESSAGE);
  const chunks = splitIntoChunks(clean);
  if (chunks.length > POLICY_DRAFT_MAX_CHUNKS) throw new AppError(422, TOO_LONG_MESSAGE);

  const normalised = normaliseForMatch(clean);
  const readings: VerifiedReading[] = [];
  const warnings: string[] = [];
  const parts = chunks.length;
  // One part at a time: each call is budget-checked on its own (preflight), and a second provider
  // slot is not worth holding for a draft an admin waits on once a year.
  for (const [i, chunk] of chunks.entries()) {
    stopIfGone();
    const label = parts > 1 ? `Part ${i + 1} of ${parts}` : "The document";
    const { raw } = await draftHrPolicyChunk({ text: chunk, part: i + 1, parts, userId: actor.id });
    if (!raw) {
      warnings.push(`${label} could not be read by the assistant; nothing from it is in the draft.`);
      continue;
    }
    const reading = verifyReading(sanitiseAiOutput(raw), normalised);
    readings.push(reading);
    warnings.push(...reading.warnings.map((w) => (parts > 1 ? `Part ${i + 1}: ${w}` : w)));
  }
  if (!readings.length) throw new AppError(502, "The assistant could not read that document. Try again.");

  const merged = mergeReadings(readings);
  const built = buildDraft(merged.entries);
  warnings.push(...built.warnings);
  // Both modes: these are what the dialog flags, so Quick mode warns about them too.
  const unconfirmed = built.sources.filter((s) => s.status === "unconfirmed").length;
  const inferred = built.sources.filter((s) => s.status === "inferred").length;
  if (unconfirmed) warnings.push(`${unconfirmed} value(s) could not be matched to a sentence in the document. Check them before applying.`);
  if (inferred)
    warnings.push(
      `${inferred} value(s) were read from a sentence that does not state them outright (a yes/no rule, a choice, or a figure the sentence does not write). Check them before applying.`
    );

  // New codes get colour, on and a place after the existing types; existing codes keep theirs.
  const existingTypes = await prisma.leaveType.findMany({ select: { code: true, sortOrder: true } });
  const created = fillNewTypeDefaults(built.draft, existingTypes);
  if (created.length)
    warnings.push(
      `New leave type(s) ${created.join(", ")}: drafted with the default colour, switched on, listed after your existing types and, unless the document says otherwise, no supporting-document rule. Change them after applying if needed.`
    );
  if (parts > 1) warnings.push(`The document was read in ${parts} parts. "Not found" lists the usual policy items no part stated.`);
  const notFound = notFoundFor(readings, built.draft, parts);

  // The same dry run as POST /policy/preview: reads only, writes nothing.
  const preview = await transferPolicy(actor.id, built.draft, true, entitled.leaveManagementEnabled);

  const holidays = built.draft.holidayCalendars.reduce((n, c) => n + c.holidays.length, 0);
  await audit(actor.id, "attendance.policy_ai_drafted", "Workspace", "policy", {
    mode,
    fileType: path.extname(file.originalname).toLowerCase().replace(/^\./, ""),
    bytes: file.size ?? file.buffer.length,
    chunks: parts,
    counts: {
      leaveTypes: built.draft.leaveTypes.length,
      holidayCalendars: built.draft.holidayCalendars.length,
      holidays,
      settings: Object.keys(built.draft.attendanceSettings).length + Object.keys(built.draft.leaveSettings).length,
      values: built.sources.length,
      unconfirmed,
      inferred,
      newLeaveTypes: created.length,
      notFound: notFound.length,
      conflicts: merged.conflicts.length,
      unreadParts: parts - readings.length
    }
  });

  return {
    mode,
    draft: built.draft,
    sources: built.sources,
    notFound,
    conflicts: merged.conflicts,
    warnings: [...new Set(warnings)].slice(0, MAX_WARNINGS),
    preview,
    chunks: parts,
    truncated: false
  };
}
