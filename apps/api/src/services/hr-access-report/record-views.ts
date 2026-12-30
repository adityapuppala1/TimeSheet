/**
 * HRMS known-gap fix A2: unmasked hr:view reads of one person's record are logged in the data access log as "opened" rows:
 *   - the person page's profile (GET /api/hr/people/:userId/profile)         hr.profile_viewed    { subjectUserId }
 *   - a candidate's details, personal email and phone (GET /pre-joiners/:id) hr.pre_joiner_viewed { preJoinerId }
 *   - an exit record, the interview's answers included (GET /exits/:exitId)  hr.exit_viewed       { exitId, subjectUserId, interview }
 *   - a submitted review opened by HR (programme phase 6 D23)                hr.performance_review_viewed { subjectUserId, cycleId }
 *   - what a joiner typed on their page (programme phase 5 D10)              hr.joining_details_viewed { preJoinerId }
 *   - one person's pay, and the lines of a pay review (phase 8 D17)         hr.pay_viewed { subjectUserId }, hr.pay_review_viewed
 *   - a background check (phase 5 D16)                                       hr.background_check_viewed { preJoinerId, subjectUserId }
 *   - a list that shows pay: the people of a salary run, loans, recoveries, payments made once, corrections, the set-up, the list of tax declarations   hr.salary_list_viewed { subjectUserId, list, month }
 * The directory list is not logged: it has no single subject. Neither is a person opening their OWN record (their data,
 * not an access to someone else's; the log's A4 rule would hide it from them anyway).
 *
 * NO FLOOD: one row per viewer, record and hour. The marker is the shared counter (services/hr-rate-limit-counter.ts, shared
 * by every replica) on `hr-view:<org>:<area>:<viewer>:<record>`, a window of HR_ACCESS_LOG_VIEW_DEDUPE_MS: an open finding a
 * live marker writes nothing; otherwise it writes the row FIRST and only then sets the marker. If the counter cannot be
 * reached, the row is written anyway (a duplicate row is better than a missing one); two opens racing in the same instant
 * may both write one, for the same reason.
 *
 * A LOOK THAT CANNOT BE RECORDED DOES NOT HAPPEN (plan 8 D7): the route awaits this before it answers, and a failed audit
 * write fails the request having set no marker, so the next open writes the row (review fix: the old claim-first order left
 * the marker set for the hour when giving it back failed too).
 *
 * The ids come from the rows the service LOADED (the view it returned), never from the route's raw params. Ids only in the
 * metadata (and `interview`, a flag): nothing here is ever shown raw (access-actions.ts builds the label and the detail).
 * Every action is in HR_ACCESS_LOG_ACTIONS, so Ask AI drops it (D8). The exit and pre-joiner actions sit under their module's
 * prefix and entity, so the Audit log page's own-row rules (plan 6 D5) apply to them unchanged.
 */
import { HR_ACCESS_LOG_VIEW_DEDUPE_MS } from "@timesheet/shared";
import { tenantContext } from "../../config/tenant-context.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { audit } from "../audit.service.js";
import { hrRateLimitCounter } from "../hr-rate-limit-counter.js";

export interface HrRecordViewer {
  id: string;
  ip?: string | null;
}

export type HrSalaryListName = "RUN_PEOPLE" | "LOAN" | "RECOVERY" | "ONE_OFF" | "CORRECTIONS" | "SETUP" | "SETUP_PEOPLE" | "TAX_DECLARATIONS" | "SETTLEMENTS" | "BONUS" | "YEAR_DATA";
export type HrRecordView =
  | { area: "profile"; subjectUserId: string }
  | { area: "pre_joiner"; preJoinerId: string }
  | { area: "exit"; exitId: string; subjectUserId: string; interview: boolean }
  | { area: "performance"; entryId: string; cycleId: string; subjectUserId: string }
  | { area: "joining"; preJoinerId: string }
  | { area: "pay"; subjectUserId: string }
  | { area: "pay_review"; roundId: string }
  /** `month`: of the run, for its people only. `subjectUserId`: when the list was asked for one person. */
  | { area: "salary_list"; list: HrSalaryListName; month: string | null; subjectUserId: string | null }
  | { area: "background"; checkId: string; preJoinerId: string | null; subjectUserId: string | null };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function recordIdOf(view: HrRecordView): string {
  if (view.area === "profile" || view.area === "pay") return view.subjectUserId;
  if (view.area === "pay_review") return view.roundId;
  if (view.area === "salary_list") return `${view.list}:${view.month ?? ""}:${view.subjectUserId ?? ""}`;
  if (view.area === "performance") return view.entryId;
  if (view.area === "background") return view.checkId;
  return view.area === "exit" ? view.exitId : view.preJoinerId;
}

/** The de-duplication key: per workspace, area, viewer and record (ids lower-cased: the id columns compare that way). */
export function hrRecordViewKey(viewerId: string, view: HrRecordView): string {
  const org = tenantContext.getStore()?.orgId ?? "-";
  return `hr-view:${org}:${view.area}:${viewerId.toLowerCase()}:${recordIdOf(view).toLowerCase()}`;
}

/** True when this hour's row is already written (a live marker). The counter unreachable: false (write it anyway). */
async function alreadyRecorded(key: string, now: Date): Promise<boolean> {
  try {
    return (await hrRateLimitCounter().get(key, now)) !== null;
  } catch (error) {
    console.warn(`[hr-access-log] could not de-duplicate an opened-record row (${errorCodeOf(error)}); writing it anyway.`);
    return false;
  }
}

/** Sets the hour's marker AFTER the row is written. A failure only risks a duplicate row on the next open. */
async function markRecorded(key: string, now: Date): Promise<void> {
  try {
    await hrRateLimitCounter().increment(key, HR_ACCESS_LOG_VIEW_DEDUPE_MS, now);
  } catch (error) {
    console.warn(`[hr-access-log] could not mark an opened-record row as written (${errorCodeOf(error)}); the next open may write another.`);
  }
}

async function write(viewer: HrRecordViewer, view: HrRecordView): Promise<void> {
  const provenance = viewer.ip ? { ipAddress: viewer.ip } : undefined;
  if (view.area === "pay") {
    await audit(viewer.id, "hr.pay_viewed", "HrPayPerson", view.subjectUserId, { subjectUserId: view.subjectUserId }, provenance);
  } else if (view.area === "pay_review") {
    await audit(viewer.id, "hr.pay_review_viewed", "HrPayRound", view.roundId, undefined, provenance);
  } else if (view.area === "salary_list") {
    await audit(viewer.id, "hr.salary_list_viewed", "HrSalaryResult", undefined, { subjectUserId: view.subjectUserId, list: view.list, month: view.month }, provenance);
  } else if (view.area === "profile") {
    await audit(viewer.id, "hr.profile_viewed", "EmployeeProfile", view.subjectUserId, { subjectUserId: view.subjectUserId }, provenance);
  } else if (view.area === "pre_joiner") {
    await audit(viewer.id, "hr.pre_joiner_viewed", "HrPreJoiner", view.preJoinerId, { preJoinerId: view.preJoinerId }, provenance);
  } else if (view.area === "joining") {
    await audit(viewer.id, "hr.joining_details_viewed", "HrPreJoiner", view.preJoinerId, { preJoinerId: view.preJoinerId }, provenance);
  } else if (view.area === "background") {
    await audit(viewer.id, "hr.background_check_viewed", "HrBackgroundCheck", view.checkId, { preJoinerId: view.preJoinerId, subjectUserId: view.subjectUserId }, provenance);
  } else if (view.area === "performance") {
    await audit(viewer.id, "hr.performance_review_viewed", "HrPerfEntry", view.entryId, { subjectUserId: view.subjectUserId, cycleId: view.cycleId }, provenance);
  } else {
    await audit(viewer.id, "hr.exit_viewed", "HrExit", view.exitId, { exitId: view.exitId, subjectUserId: view.subjectUserId, interview: view.interview }, provenance);
  }
}

/** Records that `viewer` opened the record (see the header). Await it before answering. */
export async function recordHrRecordView(viewer: HrRecordViewer, view: HrRecordView, now: Date = new Date()): Promise<void> {
  if ("subjectUserId" in view && view.subjectUserId !== null && same(viewer.id, view.subjectUserId)) return;
  const key = hrRecordViewKey(viewer.id, view);
  if (await alreadyRecorded(key, now)) return;
  // The row first: a failed write throws (the request fails) with no marker set, so the next open records it.
  await write(viewer, view);
  await markRecorded(key, now);
}
