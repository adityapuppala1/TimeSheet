# AI policy import (HR policies, item 7) — design

Status: approved by the user on 2026-12-13 (the user delegated the remaining calls: "you make the best decision").

## Intent

Setting up a workspace's HR rules today means reading the company's policy document and typing every rule in by
hand (or hand-building the policy JSON for Import & export). A super admin should instead upload the policy
(PDF, DOCX, TXT, MD), let the workspace AI draft the policy file, check it in readable form, and apply it through
the existing preview → apply path. Useful at setup and every year when the policy changes.

## Goals

- Draft the existing `timesphere-hr-policy` JSON (data-transfer.service.ts#exportPolicy shape) from a document.
- Two review modes, chosen by the admin at upload:
  - **Quick**: readable tables with warnings only; one "I have checked this" tick.
  - **Careful**: every value shows the sentence it came from; flagged values first; the admin confirms each
    section (leave types, holiday calendars, settings) before the final tick.
- Show what the AI could not find. Never invent values or dates.
- Apply only after the explicit confirmation, through the existing `POST /api/attendance/transfer/policy/preview`
  then `/apply` (the server's dry run stays the source of truth).

## Non-goals / anti-goals

- No auto-apply, ever. No new apply path. No storing the uploaded document or its text.
- No OCR: a scanned PDF (no text) is refused with a clear message.
- Not employees, onboarding, payroll (HRMS project, separate).
- A value the document does not state must stay empty (listed under "Not found"), never filled with a default.

## Approaches considered

1. **One reading, values with source sentences (chosen).** One structured-output AI call returns the draft, a
   source quote per value, and a not-found list. The server verifies each quote occurs in the extracted text;
   a value whose quote is absent is marked "not confirmed". Cheap, fast, same pattern as Requirements Studio's
   import (requirements-doc-import.service.ts + ai.service.ts#analyzeRequirementsImport).
2. **Section by section.** Better for long documents and local models; ~5 calls, slower, more budget.
3. **AI marks sentences, code maps them.** Predictable but fixed rules cannot read real policy wording. Dropped.

Decision: 1, with an automatic fallback for long text: when the extracted text exceeds one reading's limit, it
is split on paragraph boundaries into chunks (at most 4), each chunk is read with the same prompt, and the
results are merged (first sourced value wins; a different sourced value for the same field is reported as a
conflict for the admin to settle). Beyond 4 chunks the import refuses with "split the document" guidance.

## Design

**API** (apps/api, SUPER_ADMIN, mounted beside data transfer):
`POST /api/attendance/transfer/policy/ai-draft` — multipart file (PDF/DOCX/TXT/MD, existing upload size
limits), `mode` = `quick | careful`. Gates, in order: super admin; the same plan/feature gates as the policy
import (leave management, hrPoliciesEnabled); workspace AI on and allowed by the plan; a configured provider.
Steps: extract text (reuse requirements-doc-import extraction) → refuse empty text (scanned) → one or several
`callChat` calls with a new allowlisted feature key `hr_policy_import_draft`, prompt resolved through
`resolvePrompt` (never throws; a built-in default), structured JSON schema → validate/sanitise the AI output
with zod (unknown keys dropped, numbers clamped to the import schema's ranges) → verify every source quote
against the extracted text (normalised whitespace and case) → holiday dates are kept only when their quote
contains that date (day and month); otherwise they move to "Not found" → return
`{ draft, sources: [{ path, quote, confirmed }], notFound: [string], conflicts: [...], warnings: [...],
chunks, truncated: false }`. The draft is also run through the existing policy dry-run validation so schema
problems show before the admin edits. Audit `attendance.policy_ai_drafted` with counts, mode, file type and
size only (no text, no file name content). The AI call is logged by the existing AI usage pipeline.

**Web** (Settings → Attendance & Leave → Import & export, policy row): a "Draft from a document (AI)" action
opens a dialog: choose file + mode (Quick / Careful, with one-line explanations) → progress → the draft as the
readable policy tables (lib/policy-preview.ts) with badges: Not confirmed, Conflict, Not found list. Careful
mode adds the source sentence under each value and a "This section looks right" tick per section. Admins can
edit key leave-type numbers, holiday names/dates, remove rows, or download the draft JSON to edit offline.
"I have checked this" → the existing preview (dry run) → Apply, exactly as for an uploaded policy file.
Hidden when AI or the plan does not allow it, with a one-line reason.

## Left to the builder

Exact prompt wording, chunk size, the JSON schema layout, file names, component split, test layout.
