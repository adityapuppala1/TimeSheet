/** Pay and letter for the few who may see them (programme phase 4 D14). Each reading is audited before anything leaves. */
import { hrPayTotal, fillHrLetter, hrStrictObject, type HrOfferLetterView, type HrOfferPayView } from "@timesheet/shared";
import { z } from "zod";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { hrCompanyName } from "../hr-hiring/company.js";
import { getHrInterviewOfferSettings } from "../hr-interviews/settings.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { hrOfferNotFound, hrOfferState, loadHrOfferFor, type HrOfferContext, type HrOfferVersionRecord } from "./access.js";
import { hrOfferChecks } from "./checks.js";
import { hrOfferLetterFileName, renderHrOfferLetter } from "./letter-pdf.js";
import { openHrBudget, openHrOfferVersion, type HrStoredLetter } from "./secrets.js";
import { hrLetterValues } from "./terms.js";

const versionQuery = hrStrictObject({ version: z.string().regex(/^[1-9]\d{0,3}$/, "Choose a version from the list.").optional() });

async function versionFor(actor: HrHiringActor, id: string, query: unknown) {
  const { version: wanted } = versionQuery.parse(query);
  const context = await loadHrOfferFor(actor, id, "pay");
  const version = await prisma.hrOfferVersion.findUnique({ where: { offerId_version: { offerId: context.offer.id, version: wanted === undefined ? context.offer.version : Number(wanted) } } });
  if (!version) throw hrOfferNotFound();
  const stored = await openHrOfferVersion(version.id);
  if (!stored) throw hrOfferNotFound();
  return { context, version, ...stored };
}

const audited = (actor: HrHiringActor, { offer }: HrOfferContext, version: HrOfferVersionRecord, action: string) => auditTx(prisma, actor.id, action, "HrOffer", offer.id, { code: offer.code, version: version.version }, ipOf(actor));

export async function getHrOfferPay(actor: HrHiringActor, id: string, query: unknown): Promise<HrOfferPayView> {
  const { context, version, pay } = await versionFor(actor, id, query);
  const [budget, { minBasicPercent }] = await Promise.all([openHrBudget(context.job.requisitionId), getHrInterviewOfferSettings()]);
  const checks = hrOfferChecks({ pay, budget, minBasicPercent, noticeDays: context.application.noticeDays, joiningDate: version.joiningDate, today: hrToday() });
  await audited(actor, context, version, "hr.offer_pay_viewed");
  return { pay, total: hrPayTotal(pay), budget, checks };
}

/** A frozen letter as it was sent; a draft as it would read today, sent by the reader. */
async function partsOf(actor: HrHiringActor, { offer }: HrOfferContext, version: HrOfferVersionRecord, pay: HrOfferPayView["pay"], letter: HrStoredLetter): Promise<Pick<HrOfferLetterView, "parts" | "missing">> {
  if (version.submittedAt !== null && letter.parts) return { parts: letter.parts, missing: [] };
  return fillHrLetter(letter.body, await hrLetterValues(prisma, offer, version, pay, { company: await hrCompanyName(), senderId: actor.id }));
}

export async function getHrOfferLetter(actor: HrHiringActor, id: string, query: unknown): Promise<HrOfferLetterView> {
  const { context, version, pay, letter } = await versionFor(actor, id, query);
  const { parts, missing } = await partsOf(actor, context, version, pay, letter);
  await audited(actor, context, version, "hr.offer_letter_viewed");
  return { version: version.version, body: version.submittedAt === null ? letter.body : null, parts, pay, missing };
}

/** Of a submitted version only: a draft is no letter yet. */
export async function downloadHrOfferLetter(actor: HrHiringActor, id: string, query: unknown): Promise<{ bytes: Buffer; fileName: string }> {
  const { context, version, pay, letter } = await versionFor(actor, id, query);
  if (version.submittedAt === null || !letter.parts) throw hrOfferState("Submit the offer first. A draft has no letter yet.");
  const bytes = await renderHrOfferLetter({ company: await hrCompanyName(), code: context.offer.code, parts: letter.parts, pay });
  await audited(actor, context, version, "hr.offer_letter_downloaded");
  return { bytes, fileName: hrOfferLetterFileName(context.offer.code) };
}
