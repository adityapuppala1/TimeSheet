/**
 * HRMS phase 6: the retention preview, the DRY RUN every erase starts from (plan 6 D10, D13).
 *
 * hr:config, core on, a case not about the caller (else the same 404 as an unknown id). It plans the person's erase
 * exactly as the erase will (anonymiser.ts#planHrErase, read without locks) and writes NOTHING but its own audit row,
 * hr.retention_previewed { caseId }. It answers, per category, the counts due now (document TYPE names, never a file
 * name; a restricted type only as "Restricted documents") and what is kept until when, the blockers as codes (the web
 * shows HR_RETENTION_BLOCKER_TEXT), and the previewHash an erase must send back: an erase whose plan, re-read under its
 * locks, hashes differently is refused (409 HR_RETENTION_CHANGED).
 */
import type { HrRetentionPreview } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { auditTx } from "../audit.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrChecklistToday } from "../hr-checklists/run-views.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { isInsurerUntold } from "../hr-benefits/insurer.js";
import { HR_RETENTION_CASE_ENTITY, hrAuditScrubCount, hrRetentionCaseNotFound, planHrErase } from "./anonymiser.js";
import { assertHrRetentionConfig, hrSubjectOfCase, visibleHrRetentionCase } from "./retention-cases.js";
import { hrRetentionDueSummary } from "./retention-rules.js";

const AUDIT_LABEL = "Free text in the HR history";

export async function previewHrRetentionCase(actor: HrActor, caseId: string, now: Date = new Date()): Promise<HrRetentionPreview> {
  assertHrRetentionConfig(actor);
  await assertHrmsModuleEnabled("core");
  const row = await visibleHrRetentionCase(actor, caseId);
  const subject = hrSubjectOfCase(row);
  const today = hrChecklistToday(now);
  const planning = subject ? await planHrErase(prisma, subject, today, { caseRow: row, now }) : null;
  if (!planning) throw hrRetentionCaseNotFound();
  const auditCount = await hrAuditScrubCount(prisma, planning);
  await auditTx(prisma, actor.id, "hr.retention_previewed", HR_RETENTION_CASE_ENTITY, row.id, { caseId: row.id }, actor.ip ? { ipAddress: actor.ip } : undefined);
  return {
    caseId: row.id,
    previewHash: planning.previewHash,
    dueNow: [...hrRetentionDueSummary(planning.plan.due), ...(auditCount > 0 ? [{ category: "audit", label: AUDIT_LABEL, count: auditCount }] : [])],
    keptUntil: planning.plan.kept.map((k) => ({ category: k.category, label: k.label, until: k.until, count: k.count })),
    blockers: planning.blockers,
    warnings: subject?.kind === "USER" && (await isInsurerUntold(prisma, subject.userId, today)) ? ["INSURER_NOT_TOLD"] : []
  };
}
