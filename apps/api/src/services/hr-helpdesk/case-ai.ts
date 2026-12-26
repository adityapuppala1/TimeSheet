/** What the HR help pages hand to AI (programme phase 7 D30), after deciding who may ask. The helpers decide what may be read. */
import { hrCaseSuggestSchema, hrPolicyQuestionSchema, type HrCaseReplyDraft, type HrCaseSuggestion, type HrPolicyAnswer } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { answerFromPolicies, draftCaseReply, suggestCaseCategory } from "../hr-support-ai/index.js";
import { openHrText } from "../hr-support/seal.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { loadCaseFor } from "./access.js";
import { readCaseEvents } from "./case-records.js";
import { isLive } from "./case-views.js";
import { getHrHelpdeskSettings, hrCaseCategoryNamed, hrCaseCategoryOf } from "./settings.js";

export async function askHrPolicies(actor: HrHiringActor, body: unknown): Promise<HrPolicyAnswer> {
  const { question } = hrPolicyQuestionSchema.parse(body);
  await assertHrmsModuleEnabled("helpdesk");
  return answerFromPolicies(question, actor.id);
}

export async function suggestHrCaseCategory(actor: HrHiringActor, body: unknown): Promise<HrCaseSuggestion> {
  const { subject, details } = hrCaseSuggestSchema.parse(body);
  await assertHrmsModuleEnabled("helpdesk");
  const { categories } = await getHrHelpdeskSettings();
  return suggestCaseCategory(subject, details, categories.filter((c) => !c.archived), actor.id);
}

/** Only what the employee can see is handed on: never a note, a file or who anybody is. */
export async function draftHrCaseReply(actor: HrHiringActor, id: string): Promise<HrCaseReplyDraft> {
  const { row, settings } = await loadCaseFor(actor, id, "desk");
  await assertHrmsModuleEnabled("helpdesk");
  if (!isLive(row.status)) throw new AppError(409, "This case is resolved. Reopen it to write a reply.", { code: "HR_CASE_STATE" });
  const [sealed, events] = await Promise.all([prisma.hrCase.findUniqueOrThrow({ where: { id }, select: { detailsEnc: true } }), readCaseEvents(prisma, id)]);
  const messages = events.filter((e) => e.text !== null && e.kind !== "NOTE").map((e) => ({ from: e.byId === row.personId ? ("EMPLOYEE" as const) : ("HR" as const), text: e.text ?? "" }));
  const facts = { category: hrCaseCategoryNamed(settings, row.categoryId).name, subject: row.subject, details: openHrText("HrCase", id, "details", sealed.detailsEnc) ?? "", messages };
  return draftCaseReply(facts, hrCaseCategoryOf(settings, row.categoryId)?.aiAllowed === true, row.personId, actor.id);
}
