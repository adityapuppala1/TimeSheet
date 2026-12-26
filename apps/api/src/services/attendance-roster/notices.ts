/**
 * Roster notices, after the commit and best effort: in the app and by mail. A subject names no person, shift or number, and the text
 * says no more than the subject: the roster itself is on the page.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification } from "../notify.service.js";
import { registerRosterEndedNotice } from "./switch-off.js";

const LOG = "[roster-notice]";
const LINK = "/app/attendance?tab=roster";

export const ROSTER_NOTICES = {
  PUBLISHED: { category: "attendance.roster", title: "Your roster has changed", body: "A new roster was published for you. Open the roster to see your days." },
  SWAP_ASKED: { category: "attendance.roster_action", title: "A colleague asks to swap a day", body: "Open the roster to see the days and to answer." },
  SWAP_AGREED: { category: "attendance.roster_action", title: "A swap waits for your decision", body: "Two people of a team you plan have agreed on a swap. Open the roster to approve or refuse it." },
  SWAP_APPROVED: { category: "attendance.roster", title: "Your swap was approved", body: "Your roster has changed. Open the roster to see your days." },
  SWAP_REFUSED: { category: "attendance.roster", title: "Your swap was not approved", body: "Your days stay as they were. Open the roster to see the answer." },
  SWAP_ENDED: { category: "attendance.roster", title: "A swap has ended", body: "Your days stay as the roster shows them. Open the roster to see them." },
  CLEARED: { category: "attendance.roster", title: "Your roster has changed", body: "Days to come were taken off your roster. Your usual shift counts on them. Open the roster to see your days." },
  SWITCHED_OFF: { category: "attendance.roster", title: "The roster was switched off", body: "Your days to come on the roster, and swaps that were waiting, have ended. Your usual shift counts again." }
} as const;
export type RosterNotice = keyof typeof ROSTER_NOTICES;

async function send(userIds: Iterable<string>, what: RosterNotice): Promise<void> {
  try {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return;
    const { category, title, body } = ROSTER_NOTICES[what];
    const people = await prisma.user.findMany({ where: { id: { in: ids }, ...HR_ORG_PERSON_WHERE }, select: { id: true, name: true } });
    await forEachInOrder(people, async (person) => {
      const vars = { name: person.name, subject: title, message: body };
      await dispatchNotification({
        userId: person.id,
        category,
        title,
        body,
        link: LINK,
        email: { templateKey: "roster.notice", vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path: "/app/attendance" }) } }
      }).catch((error: unknown) => console.error(`${LOG} a notice failed: ${errorCodeOf(error)}`));
    });
  } catch (error) {
    console.error(`${LOG} notices failed: ${errorCodeOf(error)}`);
  }
}

export const tellRoster = (userIds: Iterable<string>, what: RosterNotice): void => runInBackground(send(userIds, what), "roster-notice");
registerRosterEndedNotice((userIds) => tellRoster(userIds, "SWITCHED_OFF"));
