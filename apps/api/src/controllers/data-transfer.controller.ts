/**
 * 7.6 Import & export (/api/attendance/transfer): SUPER_ADMIN only, here and in the service.
 *
 *   GET  /:dataset/export?from=&to=   a CSV (or the policy JSON) download
 *   POST /:dataset/preview {content}  a dry run: what each row would do, nothing written
 *   POST /:dataset/apply   {content}  the same checks, then the writes; audited with counts only
 *   POST /policy/ai-draft  multipart file + mode (quick | careful): the AI drafts the policy file from a
 *                          policy document; a dry run only (services/hr-policy-ai-draft.service.ts)
 *
 * The datasets and their columns: services/data-transfer.service.ts.
 */
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { aiRateLimit } from "../middleware/ai-rate-limit.js";
import { requireAuth, requireSuperAdmin } from "../middleware/auth.js";
import { AppError } from "../middleware/error.js";
import { preserveTenantContext, requirementsImportUpload } from "../middleware/upload.js";
import { validate } from "../middleware/validate.js";
import { isoDate } from "../services/attendance-settings.service.js";
import { CSV_MAX_CHARS } from "../services/attendance-csv.service.js";
import { TRANSFER_DATASETS, exportDataset, importDataset, type TransferDataset } from "../services/data-transfer.service.js";
import { POLICY_DRAFT_MODES, assertPolicyDraftAllowed, draftPolicyFromDocument } from "../services/hr-policy-ai-draft.service.js";

export const dataTransferRouter = Router();
dataTransferRouter.use(requireAuth, requireSuperAdmin);

const params = z.object({ dataset: z.enum(TRANSFER_DATASETS) });
const importBody = z.object({ content: z.string().min(1).max(CSV_MAX_CHARS) }).strict();
const MAX_RANGE_DAYS = 400;

function rangeOf(query: Record<string, unknown>): { from: string; to: string } {
  const today = new Date().toISOString().slice(0, 10);
  const from = typeof query.from === "string" && query.from ? query.from : `${today.slice(0, 4)}-01-01`;
  const to = typeof query.to === "string" && query.to ? query.to : today;
  if (!isoDate.safeParse(from).success || !isoDate.safeParse(to).success) throw new AppError(422, "from and to must be dates (YYYY-MM-DD).");
  if (to < from) throw new AppError(422, "to is before from.");
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_RANGE_DAYS) throw new AppError(422, `Export at most ${MAX_RANGE_DAYS} days at a time.`);
  return { from, to };
}

dataTransferRouter.get("/:dataset/export", validate(z.object({ params })), async (req, res) => {
  const dataset = params.parse(req.params).dataset as TransferDataset;
  const out = await exportDataset(req.user!, dataset, rangeOf(req.query));
  res.setHeader("Content-Type", out.type === "json" ? "application/json; charset=utf-8" : "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${out.filename}"`);
  res.setHeader("Cache-Control", "no-store");
  res.send(out.body);
});

dataTransferRouter.post("/:dataset/preview", validate(z.object({ params, body: importBody })), async (req, res) => {
  const dataset = params.parse(req.params).dataset as TransferDataset;
  res.json(await importDataset(req.user!, dataset, importBody.parse(req.body).content, true));
});

dataTransferRouter.post("/:dataset/apply", validate(z.object({ params, body: importBody })), async (req, res) => {
  const dataset = params.parse(req.params).dataset as TransferDataset;
  res.json(await importDataset(req.user!, dataset, importBody.parse(req.body).content, false));
});

const aiDraftForm = z.object({ mode: z.enum(POLICY_DRAFT_MODES) });

/**
 * Role, plan and workspace AI, checked BEFORE multer buffers up to 15 MB of upload: a tenant without
 * the plan or the AI is refused without its file being read. The mode is in the multipart body, so it
 * is checked after multer; the service repeats these gates as the second layer.
 */
const policyDraftGate: RequestHandler = async (req, _res, next) => {
  await assertPolicyDraftAllowed(req.user!);
  next();
};

// Writes nothing: the draft comes back with a policy dry run, and the admin applies it later through
// /policy/preview and /policy/apply above. requireSuperAdmin (router-wide) and policyDraftGate run
// before multer, so nobody else's upload is ever parsed. The upload middleware and its limits (15 MB,
// one file, a few small fields, PDF/DOCX/TXT/MD) are Requirements Studio's import's;
// preserveTenantContext must wrap multer (see middleware/upload.ts).
dataTransferRouter.post("/policy/ai-draft", aiRateLimit, policyDraftGate, preserveTenantContext(requirementsImportUpload.single("file")), async (req, res) => {
  const form = aiDraftForm.safeParse({ mode: (req.body as { mode?: unknown } | undefined)?.mode });
  if (!form.success) throw new AppError(422, 'mode must be "quick" or "careful".');
  // The client closing the dialog (or losing the connection) stops the reading before the next AI call.
  const gone = new AbortController();
  res.once("close", () => {
    if (!res.writableFinished) gone.abort();
  });
  if (req.socket.destroyed) gone.abort();
  res.json(await draftPolicyFromDocument(req.user!, req.file, form.data.mode, { signal: gone.signal }));
});
