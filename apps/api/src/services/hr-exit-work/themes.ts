/** What several leavers say (programme phase 8 D25): from five interviews with text on, without names, never kept. */
import { randomInt } from "node:crypto";
import { HR_EXIT_INTERVIEW_REASON_LABELS, HR_EXIT_SMALL_GROUP, HR_EXIT_THEMES_MIN, hrExitNumbersQuerySchema, type HrExitThemes } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { audit } from "../audit.service.js";
import { assertThemesOn, groupInterviews, mayReadInterview } from "../hr-exit-ai/index.js";
import type { HrInterviewText } from "../hr-exit-prompts.js";
import { readExitSealed } from "../hr-offboarding/exit-views.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { HR_EXIT_WORK_STATUSES } from "./access.js";
import { exitPeriodOf } from "./period.js";
import type { HrExitActor } from "./settings.js";

const MAX_INTERVIEWS = 200;

/** In random order, so a number says nothing about who. */
function shuffled<T>(items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function interviewsOf(period: { start: Date; end: Date }, viewerId: string): Promise<HrInterviewText[]> {
  const exits = await prisma.hrExit.findMany({
    where: { status: { in: [...HR_EXIT_WORK_STATUSES] }, erasedAt: null, interviewAt: { not: null }, lastWorkingDate: { gte: period.start, lte: period.end }, userId: { not: viewerId } },
    select: { id: true },
    orderBy: { interviewAt: "desc" },
    take: MAX_INTERVIEWS
  });
  const found: HrInterviewText[] = [];
  await forEachInOrder(exits, async ({ id }) => {
    const { interview } = await readExitSealed(prisma, id);
    if (!interview) return;
    const texts = [interview.wentWell, interview.improve].map((t) => t?.trim() ?? "").filter((t) => t !== "");
    if (texts.length > 0 && mayReadInterview(texts)) found.push({ mainReason: HR_EXIT_INTERVIEW_REASON_LABELS[interview.mainReason], texts });
  });
  return shuffled(found);
}

export async function getExitThemes(actor: HrExitActor, body: unknown): Promise<HrExitThemes> {
  const period = exitPeriodOf(hrExitNumbersQuerySchema.parse(body).to);
  await assertHrmsModuleEnabled("offboarding");
  await assertThemesOn();
  const interviews = await interviewsOf(period, actor.id);
  const enough = interviews.length >= HR_EXIT_THEMES_MIN;
  // Recorded before anything goes out. The number of interviews only when it is no small group.
  await audit(actor.id, "hr.exit_themes_used", "HrExit", undefined, { from: period.from, to: period.to, sent: enough }, ipOf(actor));
  if (!enough) return { from: period.from, to: period.to, themes: null };
  const people = await prisma.user.findMany({ where: { isAgent: false }, select: { name: true } });
  const themes = await groupInterviews(interviews, people.map((p) => p.name), actor.id);
  return { from: period.from, to: period.to, themes: themes.map(({ title, detail, count }) => ({ title, detail, often: count >= HR_EXIT_SMALL_GROUP })) };
}
