/**
 * HRMS phase 6: the exit notices (spec 3.8; plan 6 D16; the categories hr.exit and hr.exit_action, the template key hr.exit).
 * Filled by Task 2; the signature (Task 1) is final. Task 3's handlers and Task 4's worker call it after their commits.
 *
 * WHO IS TOLD WHAT (D16), everyone minus the actor and never the subject through the HR set:
 *   - submitted: the manager (or, without an active one, the HR set) and the HR set           -> hr.exit_action
 *   - accepted, withdrawn, rescinded: the person, the manager and the HR set                    -> hr.exit
 *   - last_day_changed: the person and the manager                                               -> hr.exit
 *   - completed: the manager, IN-APP ONLY ("<name>'s access ended after their last working day.") -> hr.exit
 *   - deactivation_blocked: the HR set                                                           -> hr.exit_action
 * The person is never told by email (or in-app) that an HR request about them is waiting (D5): no event here is a request.
 *
 * THE COPY: in-app carries the name and the days (d MMM yyyy), never a type label of a termination to anyone but HR and never a
 * reason. EMAIL carries NO name, no type, no date and no reason: fixed copy that says an update is waiting ("Someone in your
 * team has resigned. Open TimeSphere to accept it."). Template key hr.exit with the templates.hrNotice fallback; BCC-exempt by
 * the hr. prefix (C10).
 *
 * The "HR set" is loadHrDigestRecipients (one role granting hr:view AND hr:manage): someone who can open the exit and act on it.
 * A recipient who is the subject is always dropped from it (D5: an HR person never reads their own exit as HR).
 *
 * Never throws: a failure is logged by user id and error code only, and one recipient's failure does not stop the others.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { sameUserId } from "../hr-change/eligibility.js";
import { HR_CHECKLIST_ACTIVE_HUMAN_WHERE } from "../hr-checklists/checklist-rules.js";
import { loadHrDigestRecipients } from "../hr-recipients.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification, type NotificationCategory } from "../notify.service.js";

export type HrExitNoticeEvent = "submitted" | "accepted" | "withdrawn" | "rescinded" | "last_day_changed" | "completed" | "deactivation_blocked";

const LOG = "[hr-exit-notice]";
const OUTCOME = "hr.exit" satisfies NotificationCategory;
const ACTION = "hr.exit_action" satisfies NotificationCategory;
const TEMPLATE_KEY = "hr.exit";
const PERSON_LINK = "/app/profile";
const TEAM_LINK = "/app/team";
const HR_LIST_PATH = "/app/people/exits";
const EXIT_WORK_PATH = "/app/exit-work";

type Audience = "person" | "manager" | "hr";
interface Recipient {
  id: string;
  name: string;
  audience: Audience;
}
interface Copy {
  title: string;
  body: string;
  link: string;
  /** null: in-app only. */
  email: { subject: string; message: string; path: string } | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** d MMM yyyy in UTC (a @db.Date is UTC midnight). */
function dayLabel(d: Date | null): string {
  if (!d) return "not set";
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

interface ExitFacts {
  id: string;
  name: string;
  userId: string;
  proposed: string;
  lastDay: string;
}

const PERSON_EMAIL = { subject: "An update about your employment", message: "There's an update about your employment. Open TimeSphere to read it.", path: PERSON_LINK };
const MANAGER_EMAIL = { subject: "An update about someone in your team", message: "There's an update about someone in your team. Open TimeSphere to read it.", path: TEAM_LINK };
const HR_EMAIL = { subject: "An update about an exit", message: "There's an update about someone's exit. Open TimeSphere to read it.", path: HR_LIST_PATH };
const EMAIL_BY_AUDIENCE: Record<Audience, Copy["email"]> = { person: PERSON_EMAIL, manager: MANAGER_EMAIL, hr: HR_EMAIL };

type Make = (title: string, body: string) => Copy;
type CopyRule = (audience: Audience, f: ExitFacts, make: Make) => Copy | null;

/** One line per audience: the person's copy, else everyone else's. */
const personOrOthers = (person: [string, string], others: (f: ExitFacts) => [string, string]): CopyRule => (audience, f, make) =>
  audience === "person" ? make(...person) : make(...others(f));

/** In-app copy per event and audience; null: this audience is not told. */
const COPY_RULES: Record<HrExitNoticeEvent, CopyRule> = {
  submitted: (audience, f, make) => {
    if (audience === "person") return null;
    if (audience === "manager") {
      const copy = make(`${f.name} has resigned`, `Last day proposed: ${f.proposed}. Open My team to accept it.`);
      return { ...copy, email: { subject: "Someone in your team has resigned", message: "Someone in your team has resigned. Open TimeSphere to accept it.", path: TEAM_LINK } };
    }
    const copy = make(`${f.name} has resigned`, `Last day proposed: ${f.proposed}.`);
    return { ...copy, email: { subject: "A resignation to accept", message: "Someone has resigned. Open TimeSphere to review it.", path: HR_LIST_PATH } };
  },
  accepted: (audience, f, make) =>
    audience === "person" ? make("Your exit has been confirmed", `Your last working day is ${f.lastDay}.`) : make(`${f.name}'s exit has been accepted`, `Their last working day is ${f.lastDay}.`),
  withdrawn: personOrOthers(["Your resignation was withdrawn", "You are no longer leaving."], (f) => [`${f.name}'s resignation was withdrawn`, "They are no longer leaving."]),
  rescinded: personOrOthers(["Your exit was cancelled", "You are no longer leaving."], (f) => [`${f.name}'s exit was cancelled`, "They are no longer leaving."]),
  last_day_changed: (audience, f, make) => {
    if (audience === "hr") return null;
    return audience === "person"
      ? make("Your last working day has changed", `Your last working day is now ${f.lastDay}.`)
      : make(`${f.name}'s last working day has changed`, `Their last working day is now ${f.lastDay}.`);
  },
  completed: (audience, f, make) => (audience === "manager" ? { ...make(`${f.name} has left`, `${f.name}'s access ended after their last working day.`), email: null } : null),
  deactivation_blocked: (audience, f, make) => {
    if (audience !== "hr") return null;
    const copy = make(`${f.name} can't be deactivated`, "They're the only super admin. Make someone else super admin.");
    return { ...copy, email: { subject: "A deactivation needs your attention", message: "Someone's access could not be ended after their last working day. Open TimeSphere to fix it.", path: HR_LIST_PATH } };
  }
};

/** After the exit is accepted the manager has work on it (clearance, handover), on the exit's own page. Before that, and once it is off, the page does not open. */
const HAS_EXIT_WORK: ReadonlySet<HrExitNoticeEvent> = new Set(["accepted", "last_day_changed", "completed"]);

function linkOf(event: HrExitNoticeEvent, audience: Audience, exitId: string): string {
  if (audience === "person") return PERSON_LINK;
  if (audience === "hr") return `${HR_LIST_PATH}/${exitId}`;
  return HAS_EXIT_WORK.has(event) ? `${EXIT_WORK_PATH}/${exitId}` : TEAM_LINK;
}

function copyFor(event: HrExitNoticeEvent, audience: Audience, f: ExitFacts): Copy | null {
  const link = linkOf(event, audience, f.id);
  const email = audience === "manager" ? { ...MANAGER_EMAIL, path: link } : EMAIL_BY_AUDIENCE[audience];
  const make: Make = (title, body) => ({ title, body, link, email });
  return COPY_RULES[event](audience, f, make);
}

const CATEGORY_OF: Record<HrExitNoticeEvent, NotificationCategory> = {
  submitted: ACTION,
  accepted: OUTCOME,
  withdrawn: OUTCOME,
  rescinded: OUTCOME,
  last_day_changed: OUTCOME,
  completed: OUTCOME,
  deactivation_blocked: ACTION
};

/** The person, their active manager (never the person), and the HR set (never the person), with the audience each reads as. */
async function recipientsOf(subject: { id: string; name: string; managerId: string | null; status: string; deletedAt: Date | null }): Promise<Recipient[]> {
  const out: Recipient[] = [];
  if (subject.status === "ACTIVE" && subject.deletedAt === null) out.push({ id: subject.id, name: subject.name, audience: "person" });
  if (subject.managerId !== null && !sameUserId(subject.managerId, subject.id)) {
    const m = await prisma.user.findFirst({ where: { id: subject.managerId, ...HR_CHECKLIST_ACTIVE_HUMAN_WHERE }, select: { id: true, name: true } });
    if (m) out.push({ id: m.id, name: m.name, audience: "manager" });
  }
  for (const r of await loadHrDigestRecipients()) {
    if (sameUserId(r.id, subject.id) || out.some((o) => sameUserId(o.id, r.id))) continue;
    out.push({ id: r.id, name: r.name, audience: "hr" });
  }
  return out;
}

async function sendOne(r: Recipient, category: NotificationCategory, copy: Copy, exitId: string): Promise<void> {
  try {
    await dispatchNotification({
      userId: r.id,
      category,
      title: copy.title,
      body: copy.body,
      link: copy.link,
      metadata: { exitId },
      ...(copy.email === null
        ? {}
        : {
            email: {
              templateKey: TEMPLATE_KEY,
              vars: { name: r.name, subject: copy.email.subject, message: copy.email.message },
              fallback: { subject: copy.email.subject, html: templates.hrNotice({ name: r.name, subject: copy.email.subject, message: copy.email.message, path: copy.email.path }) }
            }
          })
    });
  } catch (error) {
    console.error(`${LOG} a notice to ${r.id} failed: ${errorCodeOf(error)}`);
  }
}

/** D16, never throws. `actorId` (who caused the event) is never told; null for the worker. */
export async function noticeHrExit(event: HrExitNoticeEvent, exitId: string, actorId: string | null): Promise<void> {
  try {
    const exit = await prisma.hrExit.findUnique({ where: { id: exitId }, select: { id: true, userId: true, proposedLastDay: true, lastWorkingDate: true } });
    if (!exit) return;
    const subject = await prisma.user.findUnique({ where: { id: exit.userId }, select: { id: true, name: true, managerId: true, status: true, deletedAt: true } });
    if (!subject) return;
    const facts: ExitFacts = { id: exit.id, name: subject.name, userId: subject.id, proposed: dayLabel(exit.proposedLastDay), lastDay: dayLabel(exit.lastWorkingDate) };
    let recipients = (await recipientsOf(subject)).filter((r) => actorId === null || !sameUserId(r.id, actorId));
    // D16: a resignation with no active manager goes to the HR set alone (already in the list); with one, the manager and HR.
    if (event === "submitted") recipients = recipients.filter((r) => r.audience !== "person");
    await forEachInOrder(recipients, async (r) => {
      const copy = copyFor(event, r.audience, facts);
      if (copy) await sendOne(r, CATEGORY_OF[event], copy, exit.id);
    });
  } catch (error) {
    console.error(`${LOG} ${event} for exit ${exitId} failed: ${errorCodeOf(error)}`);
  }
}
