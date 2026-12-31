/**
 * Notices of the support modules (programme phase 7 D16, D31), after the commit and best effort: a failure is logged by code only.
 *
 * tellHrHelpUpdate is the ONE notice about help, for HR cases, private reports and the committee alike: admins read the email log
 * (recipient, subject, template), so it says nothing else, takes nothing else and carries no metadata.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification } from "../notify.service.js";

const LOG = "[hr-support-notice]";

type Category = "hr.help_update" | "hr.case_work" | "hr.expense_paid" | "hr.expense_returned";
interface Notice {
  category: Category;
  title: string;
  body: string;
  /** What the app says instead of `body`, when that is more than the email may say. */
  appBody?: string;
  link: string;
}

async function send(userIds: Iterable<string | null>, { category, title, body, appBody, link }: Notice): Promise<void> {
  try {
    const ids = [...new Set(userIds)].filter((id): id is string => id !== null);
    if (ids.length === 0) return;
    const people = await prisma.user.findMany({ where: { id: { in: ids }, ...HR_ORG_PERSON_WHERE }, select: { id: true, name: true } });
    await forEachInOrder(people, async (person) => {
      const vars = { name: person.name, subject: title, message: body };
      await dispatchNotification({
        userId: person.id,
        category,
        title,
        body: appBody ?? body,
        link,
        email: { templateKey: category, vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path: link }) } }
      }).catch((error: unknown) => console.error(`${LOG} a notice failed: ${errorCodeOf(error)}`));
    });
  } catch (error) {
    console.error(`${LOG} notices failed: ${errorCodeOf(error)}`);
  }
}

const tell = (userIds: Iterable<string | null>, notice: Notice) => runInBackground(send(userIds, notice), "hr-support-notice");

export const HR_HELP_UPDATE: Notice = { category: "hr.help_update", title: "You have an update in HR help", body: "Open HR help to read it.", link: "/app/hr-help" };

/** To an employee or a committee member. Nothing about what, or which. */
export const tellHrHelpUpdate = (userIds: Iterable<string | null>) => tell(userIds, HR_HELP_UPDATE);

/** To the people who work on a case: the code and the category only. */
export const tellHrCaseWork = (userIds: Iterable<string | null>, about: { id: string; code: string; category: string }, what: "is new" | "has an answer" | "is past its time" | "is yours now" | "was opened again") =>
  tell(userIds, { category: "hr.case_work", title: `${about.code} ${what}`, body: `HR case ${about.code}, ${about.category}, ${what}.`, link: `/app/people/cases/${about.id}` });

/** `note`: why it was sent back, for the claim's own person. In the app only: ADMIN reads the email log. */
export const tellHrExpense = (userId: string, about: { id: string; code: string; note?: string }, what: "PAID" | "RETURNED") =>
  tell([userId], {
    category: what === "PAID" ? "hr.expense_paid" : "hr.expense_returned",
    title: `${about.code} ${what === "PAID" ? "was paid" : "was sent back"}`,
    body: what === "PAID" ? `Your expense claim ${about.code} was paid.` : `Finance sent your expense claim ${about.code} back. Open it to see what to correct.`,
    ...(about.note ? { appBody: `Finance sent your expense claim ${about.code} back: ${about.note}` } : {}),
    link: `/app/expenses/${about.id}`
  });
