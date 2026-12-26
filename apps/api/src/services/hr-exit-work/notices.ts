/** Notices about leavers and pay (programme phase 8 D26). Fixed copy: no name, type, reason or amount, in the app and in the email. */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification } from "../notify.service.js";

const LOG = "[hr-exit-work-notice]";

export interface HrWorkNotice {
  category: "hr.exit_clearance" | "hr.exit_settlement" | "hr.exit_handover" | "hr.pay_record" | "hr.pay_round";
  title: string;
  body: string;
  link: string;
}

/** To active people only. Never throws: what it tells about is saved already. */
export async function sendHrWorkNotice(userIds: Iterable<string | null>, { category, title, body, link }: HrWorkNotice): Promise<void> {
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
        body,
        link,
        email: { templateKey: category, vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path: link }) } }
      }).catch((error: unknown) => console.error(`${LOG} a notice failed: ${errorCodeOf(error)}`));
    });
  } catch (error) {
    console.error(`${LOG} notices failed: ${errorCodeOf(error)}`);
  }
}
export const tellHrWork = (userIds: Iterable<string | null>, notice: HrWorkNotice) => runInBackground(sendHrWorkNotice(userIds, notice), "hr-exit-work-notice");

export const clearanceNotice = (exitId: string, what: "ASKED" | "REMINDED" | "REOPENED"): HrWorkNotice => {
  const body = {
    ASKED: "Somebody is leaving, and your part is waiting. Open it to see what is still open.",
    REMINDED: "Your part for a leaver is still open. Open it to see what is missing.",
    REOPENED: "Your part for a leaver was opened again. Open it to see why."
  }[what];
  return { category: "hr.exit_clearance", title: "You have something to do for a leaver", body, link: `/app/exit-work/${exitId}` };
};

export const settlementNotice = (exitId: string, overdue: boolean): HrWorkNotice => ({
  category: "hr.exit_settlement",
  title: overdue ? "A final settlement is overdue" : "A final settlement is due soon",
  body: overdue ? "A final settlement is past its due date and is not marked as paid." : "A final settlement is due soon and is not marked as paid.",
  link: `/app/exit-work/${exitId}`
});

/** "12 tickets and 2 projects were handed over to you". */
export function handoverNotice(counts: ReadonlyArray<{ one: string; many: string; count: number }>): HrWorkNotice {
  const parts = counts.filter((c) => c.count > 0).map((c) => `${c.count} ${c.count === 1 ? c.one : c.many}`);
  const total = counts.reduce((n, c) => n + c.count, 0);
  const list = parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  const title = `${list} ${total === 1 ? "was" : "were"} handed over to you`;
  return { category: "hr.exit_handover", title, body: `${title}. Open your work to see more.`, link: "/app/my-work" };
}
