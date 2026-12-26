/** "Everybody in this department, or with this job title, takes this course": who still has to get it. Asked again every hour, so newcomers and movers get it too. */
import type { HrTrainingRule } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import type { HrAudienceDirectory, HrAudiencePerson } from "../hr-audience.js";
import { addDays, giveCourse, isOpenRecord } from "./core.js";

function coveredBy(rule: HrTrainingRule, directory: HrAudienceDirectory): (p: HrAudiencePerson) => boolean {
  if (rule.targetKind === "DESIGNATION") return (p) => p.designationId === rule.targetId;
  const departments = directory.under([rule.targetId]);
  return (p) => p.departmentId !== null && departments.has(p.departmentId);
}

/**
 * Gives the course to everybody the rule covers who never had it. Somebody who has it, has done it, or from whom HR took it back keeps
 * that: a training that ends is given again by the certificate round, not by the rule.
 */
export async function applyRule(rule: HrTrainingRule, directory: HrAudienceDirectory, today: string): Promise<{ added: number; skipped: number }> {
  const covered = directory.people.filter(coveredBy(rule, directory));
  const had = await prisma.hrTrainingRecord.findMany({ where: { courseId: rule.courseId, userId: { in: covered.map((p) => p.id) } }, select: { userId: true, status: true, ruleId: true } });
  const keeps = new Set(had.filter((r) => isOpenRecord(r) || r.status === "DONE" || r.ruleId === rule.id).map((r) => r.userId));
  let added = 0;
  for (const p of covered) {
    if (keeps.has(p.id)) continue;
    if (await giveCourse(prisma, { courseId: rule.courseId, userId: p.id, dueOn: addDays(today, rule.dueDays), ruleId: rule.id, assignedById: rule.createdById })) added += 1;
  }
  return { added, skipped: covered.length - added };
}

export async function applyRules(directory: HrAudienceDirectory, today: string): Promise<number> {
  const rules = await prisma.hrTrainingRule.findMany({ where: { endedAt: null } });
  const live = new Set((await prisma.hrTrainingCourse.findMany({ where: { id: { in: rules.map((r) => r.courseId) }, archivedAt: null }, select: { id: true } })).map((c) => c.id));
  let added = 0;
  for (const rule of rules) if (live.has(rule.courseId)) added += (await applyRule(rule, directory, today)).added;
  return added;
}
