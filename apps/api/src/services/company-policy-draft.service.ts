/**
 * WHAT: HRMS round 3, phase 3: New policy > Draft with AI (POST /hr/policies/draft, multipart, one PDF or .docx file).
 *
 * WHY OUTSIDE services/hr-policy-library/: that folder must import nothing AI (hr-documents-ai-boundary.test.ts, plan 3b
 * D18). This module reads ONLY the file HR uploads in this request, never a stored policy, version or acceptance, and
 * imports nothing from the library; the library's publish path (policy-draft.service.ts there) imports nothing AI.
 *
 * THE RULES:
 *   - hr:config and the documents module, the same gate as every policy write (403 HR_POLICY_FORBIDDEN). The route also
 *     gates before multer reads the body.
 *   - The file is sniffed by its bytes (PDF "%PDF-", .docx a ZIP with a .docx name), up to the 3a size limit, and its text is
 *     extracted in the import worker (pdf-parse / mammoth, requirements-doc-import.service.ts). It is NEVER stored: it lives
 *     only for this request. "Use my file as-is" is the existing version upload (PDF only: versions accept PDF and images).
 *   - The AI never publishes. Its JSON is sanitised (company-policy-draft-prompt.ts) and returned for HR to review. When the
 *     workspace AI is off, out of budget, unconfigured or unable to read the file, the answer is 200 with aiUsed:false, a
 *     fixed message and blank sections, so the dialog falls back to "Use my file as-is", a template or a blank draft.
 *   - Audit: hr.policy_ai_drafted with the file type and counts only, never text or a file name.
 */
import {
  HR_DOCUMENT_MAX_BYTES,
  HR_POLICY_DRAFT_TEXT_MAX,
  HR_POLICY_SECTION_KEYS,
  emptyHrPolicyDraft,
  permissions,
  type HrPolicyDraftResult
} from "@timesheet/shared";
import { AppError } from "../middleware/error.js";
import { assertCompanyPolicyDraftAiReady, draftCompanyPolicyText } from "./ai.service.js";
import { audit } from "./audit.service.js";
import { sanitiseCompanyPolicyDraft } from "./company-policy-draft-prompt.js";
import { isHrProviderStop } from "./hr-ai-provider.js";
import { assertHrmsModuleEnabled } from "./hrms-settings.service.js";
import { extractRequirementsImportText } from "./requirements-doc-import.service.js";
import { assertUploadIsClean } from "./virus-scan.service.js";

interface DraftActor {
  id: string;
  permissions: readonly string[];
}

const writeForbidden = () => new AppError(403, "You can't change HR policies.", { code: "HR_POLICY_FORBIDDEN" });
const unsupported = () => new AppError(422, "Upload a PDF or Word (.docx) file.", { code: "HR_POLICY_DRAFT_UNSUPPORTED" });
const empty = () => new AppError(422, "The file is empty.", { code: "HR_DOCUMENT_EMPTY" });
const tooLarge = () => new AppError(413, "Files can be at most 10 MB.", { code: "HR_DOCUMENT_TOO_LARGE" });
const noText = () =>
  new AppError(422, "This file has no readable text (it may be a scanned image). Upload a text-based PDF or a Word file.", { code: "HR_POLICY_DRAFT_NO_TEXT" });
const tooLong = () =>
  new AppError(422, "This file is too long to draft in one go. Split it into smaller policies, or use it as-is.", { code: "HR_POLICY_DRAFT_TOO_LONG" });

export const AI_OFF_MESSAGE = "AI drafting isn't available in this workspace right now. Use your file as-is, or start from a template or a blank draft.";
export const AI_FAILED_MESSAGE = "The assistant could not draft this file. Use your file as-is, or start from a template or a blank draft.";

/** Fewer visible characters than this is a scan's page numbers, not a policy. */
const MIN_READABLE_CHARS = 20;

export type PolicyDraftFileKind = "pdf" | "docx";

/** Magic bytes first; the name only decides between a .docx and any other ZIP. Anything else is refused. */
export function sniffPolicyDraftFile(buffer: Buffer, originalName: string): PolicyDraftFileKind {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw empty();
  if (buffer.length > HR_DOCUMENT_MAX_BYTES) throw tooLarge();
  const ext = originalName.toLowerCase().slice(originalName.lastIndexOf("."));
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-" && ext === ".pdf") return "pdf";
  if (buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04 && ext === ".docx") return "docx";
  throw unsupported();
}

async function gate(actor: DraftActor): Promise<void> {
  if (!actor.permissions.includes(permissions.HR_CONFIG)) throw writeForbidden();
  await assertHrmsModuleEnabled("documents");
}

const blank = (message: string): HrPolicyDraftResult => ({ aiUsed: false, message, title: "", sections: emptyHrPolicyDraft(), notFound: [] });

/** The file's text, read and checked; or the fixed answer when the AI is off. Never stored. */
export type HrPolicyDraftText = { ready: true; actorId: string; kind: PolicyDraftFileKind; bytes: number; text: string } | { ready: false; result: HrPolicyDraftResult };

/** The client hung up: nobody is left to answer, so no AI call is made (or audited). */
const aborted = () => new AppError(499, "The request was cancelled.", { code: "HR_POLICY_DRAFT_CANCELLED" });

/**
 * Stage 1 (CPU and memory, runs inside the shared HR upload slot): gate, sniff, AI readiness, text extraction.
 * Split from stage 2 so the controller can give the upload slot back before the (slow) AI call.
 */
export async function readHrPolicyDraftFile(actor: DraftActor, upload: { buffer: Buffer; originalName: string }): Promise<HrPolicyDraftText> {
  await gate(actor);
  const kind = sniffPolicyDraftFile(upload.buffer, upload.originalName);
  // AI off / no budget / no provider: no point reading the file. A fixed answer, never the provider's text.
  try {
    await assertCompanyPolicyDraftAiReady();
  } catch (error) {
    if (error instanceof AppError) return { ready: false, result: blank(isHrProviderStop(error) ? error.message : AI_OFF_MESSAGE) };
    throw error;
  }
  // Scanned before a parser reads it, even though it is not stored here.
  await assertUploadIsClean(upload.buffer, "HR policy");
  // The extractor picks by extension; the name is fixed so only the sniffed kind decides.
  const { text } = await extractRequirementsImportText({ buffer: upload.buffer, originalname: `policy.${kind}` });
  const clean = text.replace(/\r\n?/g, "\n").trim();
  if (clean.replace(/\s/g, "").length < MIN_READABLE_CHARS) throw noText();
  if (clean.length > HR_POLICY_DRAFT_TEXT_MAX) throw tooLong();
  return { ready: true, actorId: actor.id, kind, bytes: upload.buffer.length, text: clean };
}

/**
 * Stage 2 (the AI call, outside the upload slot). `signal` aborted (the client hung up) before the call means no call is
 * made; aborted during it, the answer is dropped unaudited. The provider request itself is not interrupted (callChat
 * takes no signal); the per-person AI rate limit bounds that.
 */
export async function draftHrPolicyFromText(read: HrPolicyDraftText, options: { signal?: AbortSignal } = {}): Promise<HrPolicyDraftResult> {
  if (!read.ready) return read.result;
  if (options.signal?.aborted) throw aborted();
  let raw: Record<string, unknown> | null;
  try {
    ({ raw } = await draftCompanyPolicyText({ text: read.text, userId: read.actorId, signal: options.signal }));
  } catch (error) {
    if (options.signal?.aborted) throw aborted();
    // Budget reached mid-way, provider down, timeout: degrade, never a 5xx for something HR can work around.
    if (error instanceof AppError) return blank(isHrProviderStop(error) ? error.message : AI_FAILED_MESSAGE);
    throw error;
  }
  if (options.signal?.aborted) throw aborted();
  if (!raw) return blank(AI_FAILED_MESSAGE);
  const draft = sanitiseCompanyPolicyDraft(raw);
  if (draft.notFound.length === HR_POLICY_SECTION_KEYS.length) return blank(AI_FAILED_MESSAGE);
  await audit(read.actorId, "hr.policy_ai_drafted", "HrCompanyPolicy", "draft", {
    type: read.kind,
    counts: { bytes: read.bytes, sectionsFound: HR_POLICY_SECTION_KEYS.length - draft.notFound.length }
  });
  return { aiUsed: true, message: null, ...draft };
}

/** Both stages in one go (no slot split). */
export async function draftHrPolicyFromFile(
  actor: DraftActor,
  upload: { buffer: Buffer; originalName: string },
  options: { signal?: AbortSignal } = {}
): Promise<HrPolicyDraftResult> {
  return draftHrPolicyFromText(await readHrPolicyDraftFile(actor, upload), options);
}
