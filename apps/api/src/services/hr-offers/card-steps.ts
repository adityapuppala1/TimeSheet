/** The interview or offer badge on an application's card (programme phase 4), for many cards at once. For readers of the job: no name, no pay. */
import type { HrCardStep } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { wantedHrFeedback } from "../hr-interviews/access.js";

const none = { at: null, round: null, timeZone: null };

/** Application id -> its next thing. Four queries, however many cards. */
export async function hrCardSteps(applicationIds: readonly string[], now: Date): Promise<Map<string, HrCardStep>> {
  const among = { applicationId: { in: [...applicationIds] } };
  const [offers, interviews, missing] = await Promise.all([
    prisma.hrOffer.findMany({ where: { openKey: { in: [...applicationIds] } }, select: { applicationId: true, status: true, expiresOn: true } }),
    prisma.hrInterview.findMany({ where: { ...among, status: "SCHEDULED" }, orderBy: [{ startsAt: "desc" }, { id: "desc" }], select: { id: true, applicationId: true, roundName: true, startsAt: true, endsAt: true, timeZone: true, feedbackDueAt: true } }),
    wantedHrFeedback(prisma, { endsAt: { lte: now } }, { id: { in: [...applicationIds] } })
  ]);
  const owed = new Set(missing.map((m) => m.interviewId));
  const stepOf = (i: (typeof interviews)[number], kind: "INTERVIEW" | "FEEDBACK_DUE", at: Date): [string, HrCardStep] => [i.applicationId, { kind, at: at.toISOString(), round: i.roundName, timeZone: i.timeZone }];
  // Latest first, so the entry that stays is the earliest; and the later group stays over the one before it.
  return new Map<string, HrCardStep>([
    ...interviews.filter((i) => i.endsAt > now).map((i) => stepOf(i, "INTERVIEW", i.startsAt)),
    ...interviews.filter((i) => owed.has(i.id)).map((i) => stepOf(i, "FEEDBACK_DUE", i.feedbackDueAt)),
    ...offers.map((o): [string, HrCardStep] => [o.applicationId, o.status === "SENT" ? { ...none, kind: "OFFER_SENT", at: o.expiresOn.toISOString().slice(0, 10) } : { ...none, kind: "OFFER_PREPARING" }])
  ]);
}
