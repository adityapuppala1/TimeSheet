/**
 * WHAT: the checklist engine's assignment notice (plan 4a D10): someone has new checklist tasks. Sent
 * after the write committed, through runInBackground, by a start (Task 3), a manual reassignment (Task 4,
 * to the new assignee only) and a manager follow (Task 5).
 *
 * THE RULES:
 *   - IN-APP ONLY. Category hr.checklist_assigned has no settings field (notify.service SETTINGS_FIELD null)
 *     and no email template: the overdue digest (hr.checklist_overdue) is the one checklist mail.
 *     dispatchInAppToMany refuses a category with an email leg, so this can never start mailing by accident.
 *   - FIXED copy and link. Never the person, the task, the template or a count (ids-only rule, D14): the
 *     notification row outlives the checklist, and a title can say what a joining is about.
 *   - Who: each distinct id that is an ACTIVE HUMAN now (never an AI agent, a deactivated or a deleted
 *     user), as the database spells it. Nobody while the kind's module is switched off (D12: nobody is
 *     asked), and nobody for a kind that is not live.
 *   - Never throws. Log lines carry counts and error codes only (an error message can quote a row).
 */
import type { HrChecklistKind as SharedHrChecklistKind } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { getHrmsStatus } from "../hrms-settings.service.js";
import { dispatchInAppToMany, type NotificationCategory } from "../notify.service.js";
import { hrChecklistKindSpec } from "./checklist-kinds.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "./checklist-rules.js";

const CATEGORY = "hr.checklist_assigned" satisfies NotificationCategory;

/** Where an assignee sees their tasks: the Checklist tasks card on My work. A plain /app path. */
export const HR_CHECKLIST_MY_TASKS_LINK = "/app/my-work#hr-tasks";

const COPY = { title: "You have new checklist tasks", body: "Open My work to see them." } as const;

const LOG = "[hr-checklist-notice]";

/** Never throws. In-app only (category hr.checklist_assigned, D10), one per distinct ACTIVE HUMAN id, fixed copy,
 *  link "/app/my-work#hr-tasks". Skipped when the kind's module is off. Logs `[hr-checklist-notice] sent <n>` or the error code. */
export async function noticeHrChecklistAssigned(kind: SharedHrChecklistKind, userIds: readonly string[]): Promise<void> {
  try {
    const spec = hrChecklistKindSpec(kind);
    const wanted = [...new Map(userIds.filter((id) => typeof id === "string" && id !== "").map((id) => [id.toLowerCase(), id])).values()];
    if (!spec || wanted.length === 0 || !(await getHrmsStatus()).enabled[spec.module]) {
      console.info(`${LOG} sent 0`);
      return;
    }
    const people = await prisma.user.findMany({ where: { id: { in: wanted }, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true } });
    const sent = await dispatchInAppToMany({
      userIds: [...new Set(people.map((p) => p.id))],
      category: CATEGORY,
      title: COPY.title,
      body: COPY.body,
      link: HR_CHECKLIST_MY_TASKS_LINK
    });
    console.info(`${LOG} sent ${sent}`);
  } catch (error) {
    console.error(`${LOG} failed: ${errorCodeOf(error)}`);
  }
}
