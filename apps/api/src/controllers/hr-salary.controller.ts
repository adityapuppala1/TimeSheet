/**
 * Salary and tax, mounted at /api/hr/salary by hrmsRouter. People only, and only while the module is on.
 *
 *   GET  /access                                          everybody, for the menu
 *   GET  /me, /me/:month                                  employees, their own, while a super admin lets people see their results
 *   GET  /me/payslips, /me/payslips/:month                 employees, their own, under the same switch
 *   GET  /me/tax and what is under it                     employees, their own, whether or not people see their results; /compare only while they do
 *   /declarations and what is under it                    proofs, and nothing else opens it
 *   GET  /people                                          whoever holds a right, to choose somebody
 *   GET  /pay-lines                                       setup, prepare
 *   GET, PUT /setup/access; GET /setup/access/people      super admin
 *   /setup, /setup/entries, /setup/people, /setup/sites   setup
 *   /rules                                                whoever holds a right
 *   /loans, /recoveries, /one-offs, /corrections          read: prepare, approve, view; write: prepare
 *   /runs and what is under it                            read: prepare, approve, view; each step says who (services/hr-salary/runs.ts)
 *   /settlements and what is under it                     read: prepare, approve, view; start and decide: prepare; paid: prepare, approve
 *   /bonus and what is under it                           read: prepare, approve, view; approve: approve; send back: prepare, approve; the rest: prepare
 *
 *   GET  /runs/:id/people/:userId/payslip                 view
 *   GET  /pf-charge                                       prepare, approve, view, files
 *   GET  /year-data; GET /year-data/:userId               prepare, approve, view
 *   GET  /files; GET /runs/:id/files; POST /runs/:id/files/:kind      files
 *
 * The services decide who may do what, and answer 404 to everybody else, so that nobody learns what exists. Every opening of a result is
 * on record before it is answered.
 */
import { Router, type Request } from "express";
import { z } from "zod";
import { hrSalaryTaxYearSchema, hrStrictObject, type HrSalaryItemKind } from "@timesheet/shared";
import { hrSupportDownloadRateLimit, hrSupportUploadRateLimit, hrTaxCompareRateLimit, hrWriteRateLimit } from "../middleware/hr-document-rate-limit.js";
import { hrModuleOnly } from "../middleware/hr-module-only.js";
import { hrRouteErrors } from "../middleware/hr-route-errors.js";
import { getMySalaryAccess, getSalaryAccess, saveSalaryAccess } from "../services/hr-salary/access.js";
import { approveSalaryBonus, calculateSalaryBonus, decideSalaryBonus, discardSalaryBonus, getSalaryBonus, listSalaryBonuses, listSalaryBonusPeople, sendBackSalaryBonus, sendSalaryBonus, startSalaryBonus } from "../services/hr-salary/bonus.js";
import { compareSalaryRun } from "../services/hr-salary/compare.js";
import { salaryNotFound, type SalaryActor } from "../services/hr-salary/core.js";
import { checkSalaryMonth, decideSalaryCorrection, listSalaryCorrections, recordSalaryReturn, reopenSalaryCorrection } from "../services/hr-salary/corrections.js";
import { addSalaryItem, changeSalaryItem, closeSalaryItem, listSalaryItems } from "../services/hr-salary/items.js";
import { getSalaryFiles, listSalaryFileMonths, makeSalaryFile } from "../services/hr-salary/files.js";
import { getSalaryYearOf, listSalaryYear } from "../services/hr-salary/year-data.js";
import { getSalaryFundCharge } from "../services/hr-salary/fund-charge.js";
import { getSalaryRules } from "../services/hr-salary/legal-view.js";
import { addTaxProof, chooseTaxRegime, getMyTax, removeTaxProof, saveTaxDeclaration } from "../services/hr-salary/my-tax.js";
import { getMySalary, getMySalaryMonth } from "../services/hr-salary/mine.js";
import { listMyPayslips, openMyPayslip, openPayslipOf } from "../services/hr-salary/payslips.js";
import { findSalaryPeople, findSalaryRightHolders } from "../services/hr-salary/pick.js";
import { getSalaryRun, getSalaryRunPerson, listSalaryRunPeople, listSalaryRuns } from "../services/hr-salary/run-views.js";
import { approveSalaryRun, calculateSalaryRun, discardSalaryRun, leaveOutSalaryPeople, markSalaryRunPaid, noteSalaryPerson, sendBackSalaryRun, sendSalaryRun, startSalaryRun } from "../services/hr-salary/runs.js";
import { decideSalarySettlement, getSalarySettlement, listSalarySettlements, markSalarySettlementPaid, startSalarySettlement } from "../services/hr-salary/settlements.js";
import { decideSalaryEntries, getSalarySetup, listSalaryPayLines, listSalaryPersonEntries, listSalarySites, proposeSalaryEntries, withdrawSalaryEntry } from "../services/hr-salary/setup.js";
import { compareTaxRegimes } from "../services/hr-salary/tax-compare.js";
import { decideTaxDeclaration, getTaxDeclaration, listTaxDeclarations, openTaxDeclaration } from "../services/hr-salary/tax-desk.js";
import { openMyTaxProof, openTaxProof } from "../services/hr-salary/tax-files.js";
import { hrSupportPeopleOnly } from "../services/hr-support/people.js";
import { hrActorOf, hrFormErrors, hrNoStore, hrRefuseHead, hrSignedIn, isHrRouteId, sendHrDocument } from "./hr-documents.controller.js";
import { answerWithHrFiles, hrFormOf, oneHrFile, receiveHrFiles } from "./hr-support-upload.js";

const nothing = hrStrictObject({});
const idText = z.string().regex(/^[A-Za-z0-9_-]{1,191}$/, "Choose a person.");
const monthText = z.string().regex(/^2\d{3}-(0[1-9]|1[0-2])$/, "Choose a month.");
const pageText = z.string().regex(/^\d{1,4}$/, "Choose a page.");
const monthQuery = z.strictObject({ month: monthText.optional() });
const setupQuery = z.strictObject({ month: monthText.optional(), userId: idText.optional() });
const pageQuery = z.strictObject({ page: pageText.optional() });
const entryQuery = z.strictObject({ all: z.literal("1").optional(), page: pageText.optional() });
const itemQuery = z.strictObject({ userId: idText.optional(), all: z.literal("1").optional(), page: pageText.optional() });
const yearQuery = z.strictObject({ year: hrSalaryTaxYearSchema.optional() });
const bodyOf = (req: Request): unknown => req.body ?? {};
const idOf = (req: Request) => String(req.params.id);

export const hrSalaryRouter = Router();
hrSalaryRouter.use(hrNoStore, hrSignedIn, hrSupportPeopleOnly);
const write = hrWriteRateLimit("salary");
// The menu asks this on every page: it answers "nothing" while the module is off.
hrSalaryRouter.get("/access", async (req, res) => {
  nothing.parse(req.query);
  res.json(await getMySalaryAccess(hrActorOf(req)));
});
hrSalaryRouter.use(hrModuleOnly("salary"));
for (const name of ["id", "userId", "proofId"]) {
  hrSalaryRouter.param(name, (_req, _res, next, value: unknown) => {
    next(isHrRouteId(value) ? undefined : salaryNotFound());
  });
}

/* ---------- Reading ---------- */

type Read = (actor: SalaryActor, req: Request) => Promise<unknown>;
const plain =
  (run: (actor: SalaryActor, id: string) => Promise<unknown>): Read =>
  (actor, req) => {
    nothing.parse(req.query);
    return run(actor, idOf(req));
  };
const KINDS: ReadonlyArray<[path: string, kind: HrSalaryItemKind]> = [["/loans", "LOAN"], ["/recoveries", "RECOVERY"], ["/one-offs", "ONE_OFF"]];
// An opening is on record, so a HEAD must not make one.
hrSalaryRouter.head(["/runs/:id/people/:userId", "/runs/:id/people/:userId/payslip", "/me", "/me/payslips", "/me/payslips/:month", "/me/tax", "/me/tax/compare", "/me/tax/proofs/:proofId", "/me/:month", "/declarations", "/declarations/:id", "/declarations/:id/proofs/:proofId", "/runs/:id", "/runs/:id/people", "/year-data", "/year-data/:userId", "/settlements", "/settlements/:id", "/bonus/:id", "/bonus/:id/people", "/loans", "/recoveries", "/one-offs", "/corrections", "/setup", "/setup/people"], hrRefuseHead);
const READS: ReadonlyArray<[string, Read]> = [
  ["/me", plain((actor) => getMySalary(actor))],
  // These before /me/:month, which would take the word for a month.
  ["/me/payslips", plain((actor) => listMyPayslips(actor))],
  ["/me/tax", (actor, req) => getMyTax(actor, yearQuery.parse(req.query).year)],
  ["/me/tax/compare", (actor, req) => compareTaxRegimes(actor, yearQuery.parse(req.query).year)],
  ["/me/:month", (actor, req) => (nothing.parse(req.query), getMySalaryMonth(actor, String(req.params.month)))],
  ["/setup", (actor, req) => getSalarySetup(actor, setupQuery.parse(req.query))],
  ["/setup/access", plain((actor) => getSalaryAccess(actor))],
  ["/setup/access/people", (actor, req) => findSalaryRightHolders(actor, req.query)],
  ["/setup/people", (actor, req) => listSalaryPersonEntries(actor, entryQuery.parse(req.query))],
  ["/setup/sites", (actor, req) => listSalarySites(actor, monthQuery.parse(req.query))],
  ["/pay-lines", (actor, req) => listSalaryPayLines(actor, monthQuery.parse(req.query))],
  ["/people", (actor, req) => findSalaryPeople(actor, req.query)],
  ["/rules", plain((actor) => getSalaryRules(actor))],
  ...KINDS.map(([path, kind]): [string, Read] => [path, (actor, req) => listSalaryItems(actor, kind, itemQuery.parse(req.query))]),
  ["/declarations", (actor, req) => listTaxDeclarations(actor, req.query)],
  ["/declarations/:id", plain(getTaxDeclaration)],
  ["/corrections", (actor, req) => listSalaryCorrections(actor, pageQuery.parse(req.query))],
  ["/runs", plain((actor) => listSalaryRuns(actor))],
  ["/runs/:id", plain(getSalaryRun)],
  ["/settlements", plain((actor) => listSalarySettlements(actor))],
  ["/settlements/:id", plain(getSalarySettlement)],
  ["/bonus", plain((actor) => listSalaryBonuses(actor))],
  ["/bonus/:id", plain(getSalaryBonus)],
  ["/bonus/:id/people", (actor, req) => listSalaryBonusPeople(actor, idOf(req), req.query)],
  ["/year-data", (actor, req) => listSalaryYear(actor, req.query)],
  ["/year-data/:userId", (actor, req) => getSalaryYearOf(actor, String(req.params.userId), req.query)],
  ["/pf-charge", (actor, req) => getSalaryFundCharge(actor, req.query)],
  ["/files", plain((actor) => listSalaryFileMonths(actor))],
  ["/runs/:id/files", plain(getSalaryFiles)],
  ["/runs/:id/people", (actor, req) => listSalaryRunPeople(actor, idOf(req), req.query)],
  ["/runs/:id/people/:userId", (actor, req) => (nothing.parse(req.query), getSalaryRunPerson(actor, idOf(req), String(req.params.userId)))]
];
hrSalaryRouter.use("/me/tax/compare", hrTaxCompareRateLimit);
for (const [path, run] of READS) {
  hrSalaryRouter.get(path, async (req, res) => {
    res.json(await run(hrActorOf(req), req));
  });
}

/* ---------- Proofs and payslips ---------- */

const proofOf = (req: Request) => String(req.params.proofId);
hrSalaryRouter.post("/me/tax/proofs", hrSupportUploadRateLimit, ...receiveHrFiles("file"), async (req, res) => {
  await answerWithHrFiles(req, res, async (files) => addTaxProof(hrActorOf(req), hrFormOf(req), oneHrFile(files, "Choose the proof first.")));
});
const DOWNLOADS: ReadonlyArray<[string, (actor: SalaryActor, req: Request) => ReturnType<typeof openMyTaxProof>]> = [
  ["/me/tax/proofs/:proofId", (actor, req) => openMyTaxProof(actor, proofOf(req))],
  ["/declarations/:id/proofs/:proofId", (actor, req) => openTaxProof(actor, idOf(req), proofOf(req))],
  ["/me/payslips/:month", (actor, req) => openMyPayslip(actor, String(req.params.month))],
  ["/runs/:id/people/:userId/payslip", (actor, req) => openPayslipOf(actor, idOf(req), String(req.params.userId))]
];
for (const [path, open] of DOWNLOADS) {
  hrSalaryRouter.get(path, hrSupportDownloadRateLimit, async (req, res) => {
    nothing.parse(req.query);
    const { bytes, mime, name } = await open(hrActorOf(req), req);
    sendHrDocument(res, bytes, mime, name);
  });
}

// Each making is on record with its reason, so it is a POST. It answers with the file.
hrSalaryRouter.post("/runs/:id/files/:kind", write, hrSupportDownloadRateLimit, async (req, res) => {
  const { bytes, mime, name } = await makeSalaryFile(hrActorOf(req), idOf(req), String(req.params.kind), bodyOf(req));
  sendHrDocument(res, bytes, mime, name);
});

/* ---------- Writing ---------- */

type Change = (actor: SalaryActor, req: Request) => Promise<unknown>;
const withBody =
  (run: (actor: SalaryActor, body: unknown) => Promise<unknown>): Change =>
  (actor, req) =>
    run(actor, bodyOf(req));
const withId =
  (run: (actor: SalaryActor, id: string, body: unknown) => Promise<unknown>): Change =>
  (actor, req) =>
    run(actor, idOf(req), bodyOf(req));
const WRITES: ReadonlyArray<["post" | "put", string, Change]> = [
  ["put", "/setup/access", withBody(saveSalaryAccess)],
  ["post", "/setup/entries", withBody(proposeSalaryEntries)],
  ["post", "/setup/entries/decide", withBody(decideSalaryEntries)],
  ["post", "/setup/entries/:id/withdraw", (actor, req) => (nothing.parse(bodyOf(req)), withdrawSalaryEntry(actor, idOf(req)))],
  ...KINDS.flatMap(([path, kind]): Array<["post" | "put", string, Change]> => [
    ["post", path, withBody((actor, body) => addSalaryItem(actor, kind, body))],
    ["put", `${path}/:id`, withId((actor, id, body) => changeSalaryItem(actor, kind, id, body))],
    ["post", `${path}/:id/close`, withId((actor, id, body) => closeSalaryItem(actor, kind, id, body))]
  ]),
  ["put", "/me/tax/choice", withBody(chooseTaxRegime)],
  ["put", "/me/tax/declaration", withBody(saveTaxDeclaration)],
  ["post", "/me/tax/proofs/:id/remove", withId(removeTaxProof)],
  ["post", "/declarations/open", withBody(openTaxDeclaration)],
  ["post", "/declarations/:id/decide", withId(decideTaxDeclaration)],
  ["post", "/corrections/check", withBody(checkSalaryMonth)],
  ["post", "/corrections/:id/decide", withId(decideSalaryCorrection)],
  ["post", "/corrections/:id/reopen", withId(reopenSalaryCorrection)],
  ["post", "/corrections/:id/returned", withId(recordSalaryReturn)],
  ["post", "/runs", withBody(startSalaryRun)],
  ["post", "/runs/:id/calculate", withId(calculateSalaryRun)],
  ["post", "/runs/:id/send", withId(sendSalaryRun)],
  ["post", "/runs/:id/approve", withId(approveSalaryRun)],
  ["post", "/runs/:id/send-back", withId(sendBackSalaryRun)],
  ["post", "/runs/:id/mark-paid", withId(markSalaryRunPaid)],
  ["post", "/runs/:id/discard", withId(discardSalaryRun)],
  ["post", "/settlements", withBody(startSalarySettlement)],
  ["put", "/settlements/:id/decisions", withId(decideSalarySettlement)],
  ["post", "/settlements/:id/paid", withId(markSalarySettlementPaid)],
  ["post", "/bonus", withBody(startSalaryBonus)],
  ["put", "/bonus/:id/decisions", withId(decideSalaryBonus)],
  ["post", "/bonus/:id/calculate", withId(calculateSalaryBonus)],
  ["post", "/bonus/:id/send", withId(sendSalaryBonus)],
  ["post", "/bonus/:id/approve", withId(approveSalaryBonus)],
  ["post", "/bonus/:id/send-back", withId(sendBackSalaryBonus)],
  ["post", "/bonus/:id/discard", withId(discardSalaryBonus)],
  ["post", "/runs/:id/compare", withId(compareSalaryRun)],
  ["post", "/runs/:id/leave-out", withId(leaveOutSalaryPeople)],
  ["post", "/runs/:id/people/:userId/note", (actor, req) => noteSalaryPerson(actor, idOf(req), String(req.params.userId), bodyOf(req))]
];
for (const [method, path, run] of WRITES) {
  hrSalaryRouter[method](path, write, async (req, res) => {
    res.json(await run(hrActorOf(req), req));
  });
}

hrSalaryRouter.use(hrFormErrors("HR_SALARY_INVALID"));
hrSalaryRouter.use(hrRouteErrors("hr-salary"));
