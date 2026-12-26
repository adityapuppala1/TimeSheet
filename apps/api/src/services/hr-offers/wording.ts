/** Help for whoever writes letters (programme phase 4 D31), and who that is. */
import { hrLetterWordingSchema, permissions, type HrLetterWording, type HrOrgPerson } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import type { HrHiringActor } from "../hr-approval-requests/approval-requests.service.js";
import { may, type HrViewer } from "../hr-approval-requests/views.js";
import { hrForbidden, workHrJobs } from "../hr-hiring/access.js";
import { wordHrOfferLetter } from "../hr-hiring/ai/index.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { searchHrHiringPeople } from "../hr-requisitions/access.js";
import { mayPrepareHrOffer } from "./access.js";

/** hr:config, whoever works on any job, or HR who may prepare every offer. */
async function assertWritesOffers(viewer: HrViewer): Promise<void> {
  if (may(viewer, permissions.HR_CONFIG) || mayPrepareHrOffer(viewer, { recruiterId: "", hiringManagerId: "" })) return;
  if ((await prisma.hrJob.count({ where: workHrJobs(viewer) })) === 0) throw hrForbidden();
}

/** The letter with its placeholders, never a filled one. */
export async function improveHrLetter(actor: HrHiringActor, body: unknown): Promise<HrLetterWording> {
  const input = hrLetterWordingSchema.parse(body);
  await assertWritesOffers(actor);
  await assertHrmsModuleEnabled("hiring");
  return wordHrOfferLetter(input, actor.id);
}

/** Interviewers, and the manager of an offer: names only. */
export async function findHrColleagues(viewer: HrViewer, query: string): Promise<{ items: HrOrgPerson[] }> {
  await assertWritesOffers(viewer);
  return searchHrHiringPeople(query);
}
