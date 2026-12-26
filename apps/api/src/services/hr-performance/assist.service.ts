/**
 * Who may ask AI for help with an entry (programme phase 6 D20): the person with a goal they can write now, and the reviewer with a
 * review they can write now. Nobody else, HR Admins included.
 */
import type { HrPerfCommentDraft, HrPerfGapList, HrPerfGoalWording } from "@timesheet/shared";
import { hrStrictObject } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { draftPerfComment, findPerfGaps, suggestPerfGoalWording, type PerfAiSubject } from "./ai/index.js";
import { perfEntryNotFound, type HrPerfActor } from "./core.js";
import { assertOpen, assertPerfMay, findEntry, type PerfNeed } from "./entry-access.js";
import { loadRecord, relationTo, type PerfRecord } from "./records.js";
import { changeBlock, goalsBlock, reviewBlock } from "./rules.js";

const nothing = hrStrictObject({});

async function recordFor(actor: HrPerfActor, entryId: string, need: PerfNeed): Promise<PerfRecord> {
  assertPerfMay(relationTo(actor, await findEntry(entryId)), need);
  await assertHrmsModuleEnabled("performance");
  const record = await loadRecord(prisma, entryId);
  if (!record) throw perfEntryNotFound();
  return record;
}

export async function wordPerfGoal(actor: HrPerfActor, entryId: string, body: unknown): Promise<HrPerfGoalWording> {
  const { facts } = await recordFor(actor, entryId, "PERSON");
  // A sheet that can be written, or approved goals somebody may propose to change.
  assertOpen(facts.sheet === "APPROVED" ? changeBlock(facts) : goalsBlock(facts));
  return suggestPerfGoalWording(body, actor.id);
}

async function reviewSubject(actor: HrPerfActor, entryId: string, body: unknown): Promise<PerfAiSubject> {
  nothing.parse(body);
  const { entry, cycle, facts } = await recordFor(actor, entryId, "REVIEWER");
  assertOpen(reviewBlock(facts));
  return { entryId: entry.id, userId: entry.userId, periodStart: cycle.periodStart, periodEnd: cycle.periodEnd, selfDone: facts.selfDone, levels: cycle.scale?.levels.map((l) => l.label) ?? [] };
}

export async function draftPerfReviewComment(actor: HrPerfActor, entryId: string, body: unknown): Promise<HrPerfCommentDraft> {
  return draftPerfComment(await reviewSubject(actor, entryId, body), actor.id);
}
export async function checkPerfReview(actor: HrPerfActor, entryId: string, body: unknown): Promise<HrPerfGapList> {
  return findPerfGaps(await reviewSubject(actor, entryId, body), actor.id);
}
