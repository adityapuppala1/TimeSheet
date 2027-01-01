/** The hourly round for learning courses (workers/hr-news.worker.ts). Due dates, renewal and their messages are the register's (hr-training/sending.ts). */
import { prisma } from "../../config/prisma.js";
import { loadHrAudience } from "../hr-audience.js";
import { sweepLearningDrafts } from "./drafts.js";
import { tellLessonMentions } from "./mentions.js";
import { advancePaths, applyPathRules } from "./path-steps.js";
import { settleOverdueAttempts } from "./quiz.js";

/** Newcomers and movers get their paths, everybody the next course, and attempts whose time ran out their result. */
export async function runHrLearning(now: Date = new Date()): Promise<number> {
  const directory = await loadHrAudience(prisma);
  await applyPathRules(directory);
  await advancePaths({}, directory);
  const settled = await settleOverdueAttempts(now);
  await sweepLearningDrafts(now);
  return settled + (await tellLessonMentions());
}
