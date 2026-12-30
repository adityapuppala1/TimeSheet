/** What the training register asks: which of these courses people learn here now. Who may mark one done by hand is in authors.ts. A leaf: hr-training imports it. */
import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";

/** The ones with published content, while the module is on. Off: the register works as it always did. */
export async function coursesWithLessons(courseIds: readonly string[], db: Prisma.TransactionClient = prisma): Promise<ReadonlySet<string>> {
  if (courseIds.length === 0) return new Set();
  const rows = await db.hrLearningCourse.findMany({ where: { id: { in: [...new Set(courseIds)] }, status: "PUBLISHED" }, select: { id: true } });
  if (rows.length === 0 || !(await isHrmsModuleOn("learning"))) return new Set();
  return new Set(rows.map((r) => r.id));
}
