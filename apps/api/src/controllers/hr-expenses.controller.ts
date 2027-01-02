/**
 * Expense claims (programme phase 7 D22 to D28), mounted at /api/hr/expenses by hrmsRouter before /people. Open to every signed-in person:
 * the services decide by relation to the claim (services/hr-expenses/access.ts). Approving and rejecting go through /approval-requests.
 *
 *   GET  /access, /options, / (scope), /numbers, /:id, /:id/receipts/:receiptId (the file)
 *   GET, PUT /settings                                     PUT super admin; GET hr:config or hr:view
 *   POST /; PUT, DELETE /:id; POST /:id/submit, /withdraw, /path, /read-receipt (AI), /read-file (AI, multipart; stores nothing)
 *   POST /read-file                                        the same before there is a claim ("Scan a receipt")
 *   POST /:id/lines/:lineId/receipts (multipart); DELETE /:id/receipts/:receiptId
 *   GET, POST /batches; GET /batches/:id, /batches/:id.csv; POST /batches/:id/paid, /cancel; POST /:id/return      payers
 */
import { Router, type Request, type RequestHandler } from "express";
import { hrStrictObject, permissions } from "@timesheet/shared";
import { requireAnyHrAccess, requireHrSettings } from "../middleware/hr-access.js";
import { hrExpenseAiRateLimit, hrExpenseDownloadRateLimit, hrExpenseUploadRateLimit, hrExpenseWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import type { HrHiringActor } from "../services/hr-approval-requests/approval-requests.service.js";
import { claimNotFound } from "../services/hr-expenses/access.js";
import { cancelHrExpenseBatch, createHrExpenseBatch, getHrExpenseBatch, hrExpenseBatchCsv, listHrExpenseBatches, payHrExpenseBatch } from "../services/hr-expenses/batches.service.js";
import { getHrExpense, listHrExpenses } from "../services/hr-expenses/claim-views.js";
import {
  addHrReceipt,
  createHrExpense,
  deleteHrExpense,
  getHrExpenseAccess,
  getHrExpenseOptions,
  openHrReceipt,
  previewHrExpensePath,
  removeHrReceipt,
  returnHrExpense,
  saveHrExpense,
  submitHrExpense,
  withdrawHrExpense
} from "../services/hr-expenses/claims.service.js";
import { getHrExpenseNumbers } from "../services/hr-expenses/numbers.js";
import { readHrReceipt, readHrReceiptUpload, readHrScannedReceipt } from "../services/hr-expenses/receipt-ai.js";
import { getHrExpenseSettingsView, saveHrExpenseSettings } from "../services/hr-expenses/settings.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { assertHrmsModuleEnabled } from "../services/hrms-settings.service.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, oneHrFile, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

export const hrExpensesRouter = Router();
hrExpensesRouter.use(hrNoStore, hrSignedIn);
/** After a permission gate, so that one refuses before anything is read. */
const people = hrSupportPeopleOnly;

for (const param of ["id", "lineId", "receiptId"]) {
  hrExpensesRouter.param(param, (_req, _res, next, id: unknown) => {
    next(isHrRouteId(id) ? undefined : claimNotFound());
  });
}

type Read = (actor: HrHiringActor) => Promise<unknown>;
const READS: ReadonlyArray<[string, RequestHandler[], Read]> = [
  ["/access", [people], getHrExpenseAccess],
  ["/options", [people], getHrExpenseOptions],
  ["/settings", [requireAnyHrAccess(permissions.HR_VIEW, permissions.HR_CONFIG), people], getHrExpenseSettingsView],
  ["/batches", [people], listHrExpenseBatches]
];
for (const [path, gates, read] of READS) {
  hrExpensesRouter.get(path, ...gates, async (req, res) => {
    nothing.parse(req.query);
    res.json(await read(hrActorOf(req)));
  });
}
hrExpensesRouter.put("/settings", requireHrSettings, people, hrExpenseWriteRateLimit, async (req, res) => {
  res.json(await saveHrExpenseSettings(hrActorOf(req), bodyOf(req)));
});

/* ---------- Everything below is by relation, in the services ---------- */

hrExpensesRouter.use(people);

hrExpensesRouter.get("/numbers", async (req, res) => {
  res.json(await getHrExpenseNumbers(hrActorOf(req), req.query));
});
hrExpensesRouter.get("/", async (req, res) => {
  res.json(await listHrExpenses(hrActorOf(req), req.query));
});
hrExpensesRouter.post("/", hrExpenseWriteRateLimit, async (req, res) => {
  res.json(await createHrExpense(hrActorOf(req), bodyOf(req)));
});

/* ---------- Paying, before /:id ---------- */

hrExpensesRouter.post("/batches", hrExpenseWriteRateLimit, async (req, res) => {
  res.json(await createHrExpenseBatch(hrActorOf(req), bodyOf(req)));
});
hrExpensesRouter.head("/batches/:id.csv", hrRefuseHead);
hrExpensesRouter.get("/batches/:id.csv", hrExpenseDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { name, text } = await hrExpenseBatchCsv(hrActorOf(req), idOf(req));
  sendHrDocument(res, Buffer.from(text, "utf8"), "text/csv; charset=utf-8", name);
});
hrExpensesRouter.get("/batches/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrExpenseBatch(hrActorOf(req), idOf(req)));
});
hrExpensesRouter.post("/batches/:id/paid", hrExpenseWriteRateLimit, async (req, res) => {
  res.json(await payHrExpenseBatch(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrExpensesRouter.post("/batches/:id/cancel", hrExpenseWriteRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await cancelHrExpenseBatch(hrActorOf(req), idOf(req)));
});

/* ---------- A scanned receipt, before there is a claim ---------- */

/** The services check the module again; this spares the parse of a body. */
const expensesOn: RequestHandler = async (_req, _res, next) => {
  await assertHrmsModuleEnabled("expenses");
  next();
};
hrExpensesRouter.post("/read-file", hrExpenseAiRateLimit, expensesOn, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => readHrScannedReceipt(hrActorOf(req), hrFormOf(req), oneHrFile(files)));
});

/* ---------- One claim ---------- */

hrExpensesRouter.get("/:id", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getHrExpense(hrActorOf(req), idOf(req)));
});
hrExpensesRouter.put("/:id", hrExpenseWriteRateLimit, async (req, res) => {
  res.json(await saveHrExpense(hrActorOf(req), idOf(req), bodyOf(req)));
});
hrExpensesRouter.delete("/:id", hrExpenseWriteRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  await deleteHrExpense(hrActorOf(req), idOf(req));
  res.status(204).end();
});

const CHANGES = [
  ["submit", hrExpenseWriteRateLimit, submitHrExpense],
  ["withdraw", hrExpenseWriteRateLimit, withdrawHrExpense],
  ["return", hrExpenseWriteRateLimit, returnHrExpense],
  ["read-receipt", hrExpenseAiRateLimit, readHrReceipt]
] as const;
for (const [action, limiter, run] of CHANGES) {
  hrExpensesRouter.post(`/:id/${action}`, limiter, async (req, res) => {
    res.json(await run(hrActorOf(req), idOf(req), bodyOf(req)));
  });
}
hrExpensesRouter.post("/:id/path", hrExpenseWriteRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await previewHrExpensePath(hrActorOf(req), idOf(req)));
});

/* ---------- Receipts ---------- */

hrExpensesRouter.post("/:id/read-file", hrExpenseAiRateLimit, expensesOn, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => readHrReceiptUpload(hrActorOf(req), idOf(req), hrFormOf(req), oneHrFile(files)));
});
hrExpensesRouter.post("/:id/lines/:lineId/receipts", hrExpenseUploadRateLimit, expensesOn, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => {
    nothing.parse(hrFormOf(req, { optional: true }));
    return addHrReceipt(hrActorOf(req), idOf(req), String(req.params.lineId), oneHrFile(files));
  });
});
hrExpensesRouter.delete("/:id/receipts/:receiptId", hrExpenseWriteRateLimit, async (req, res) => {
  nothing.parse(bodyOf(req));
  res.json(await removeHrReceipt(hrActorOf(req), idOf(req), String(req.params.receiptId)));
});
hrExpensesRouter.head("/:id/receipts/:receiptId", hrRefuseHead);
hrExpensesRouter.get("/:id/receipts/:receiptId", hrExpenseDownloadRateLimit, async (req, res) => {
  nothing.parse(req.query);
  const { bytes, mime, name } = await openHrReceipt(hrActorOf(req), idOf(req), String(req.params.receiptId));
  sendHrDocument(res, bytes, mime, name);
});

hrExpensesRouter.use(hrFormErrors("HR_EXPENSE_INVALID"), hrRouteErrors("hr-expenses"));
