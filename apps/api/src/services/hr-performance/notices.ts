/**
 * Telling people about their reviews (programme phase 6 D19): in-app and email, category hr.performance. The cycle's name and a
 * count only: never a person, a rating, a goal, a reason or a comment, because admins read the email log. Sent after the commit;
 * never throws; a failure is logged by user id and error code.
 */
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { forEachInOrder } from "../../utils/in-order.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { HR_ORG_PERSON_WHERE } from "../hr-organisation/org-shared.js";
import { templates } from "../mail-templates.js";
import { dispatchNotification } from "../notify.service.js";

export interface PerfNotice {
  title: string;
  body: string;
  /** Where it is done, under /app. */
  link: string;
}

const CATEGORY = "hr.performance";
const entryLink = (id: string) => `/app/reviews/${id}`;
const planLink = (id: string) => `/app/people/performance/plans/${id}`;

/** The same words for every step of an improvement plan, and not even its kind: ADMIN reads the email log. */
const PLAN_WORDS = { title: "Something for you to read in Performance", body: "Something you are part of has changed. Please open it to read it." };

const peopleOf = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

export const perfNotices = {
  /** `entryId`: one's own entry, null for somebody who only reviews. `reviews`: how many people they review. */
  cycleOpened: (cycle: string, entryId: string | null, reviews: number): PerfNotice => ({
    title: `${cycle} is open`,
    body: [entryId ? `You are part of ${cycle}.` : "", reviews > 0 ? `You review ${peopleOf(reviews)} in ${cycle}.` : "", "Open it to see the steps and their dates."].filter(Boolean).join(" "),
    link: entryId ? entryLink(entryId) : "/app/team/reviews"
  }),
  goalsSent: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: goals to approve`, body: `A goal sheet for ${cycle} is waiting for your decision.`, link: entryLink(entryId) }),
  goalsApproved: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: your goals are approved`, body: `Your goals for ${cycle} are approved. You can now add check-ins.`, link: entryLink(entryId) }),
  goalsReturned: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: your goals were sent back`, body: `Your goals for ${cycle} need a change before they can be approved.`, link: entryLink(entryId) }),
  changeSent: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: a goal change to approve`, body: `A change to approved goals for ${cycle} is waiting for your decision.`, link: entryLink(entryId) }),
  changeDecided: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: your goal change was decided`, body: `There is a decision on your goal change for ${cycle}.`, link: entryLink(entryId) }),
  selfSent: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: a self review is ready`, body: `A self review for ${cycle} was sent to you. You can write your review.`, link: entryLink(entryId) }),
  reopened: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: a part was reopened`, body: `HR reopened a part of a review for ${cycle}. Please look at it again.`, link: entryLink(entryId) }),
  handedOver: (cycle: string): PerfNotice => ({ title: `${cycle}: you are now the reviewer`, body: `HR made you the reviewer of somebody in ${cycle}.`, link: "/app/team/reviews" }),
  peerAsked: (cycle: string, requestId: string): PerfNotice => ({ title: `${cycle}: you are asked for feedback`, body: `Somebody would like your feedback on a colleague for ${cycle}. You can also decline.`, link: `/app/feedback/${requestId}` }),
  published: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: your review is ready`, body: `Your review for ${cycle} is ready to read.`, link: entryLink(entryId) }),
  takenBack: (cycle: string, entryId: string): PerfNotice => ({ title: `${cycle}: your review was taken back`, body: `HR took your review for ${cycle} back to correct it. You are told when it is ready again.`, link: entryLink(entryId) }),
  managersChanged: (cycle: string, cycleId: string, people: number): PerfNotice => ({ title: `${cycle}: new managers`, body: `${people} ${people === 1 ? "person has" : "people have"} a new manager since ${cycle} was opened. Check who reviews them.`, link: `/app/people/performance/${cycleId}` }),
  planStarted: (planId: string): PerfNotice => ({ ...PLAN_WORDS, link: planLink(planId) }),
  planChanged: (planId: string): PerfNotice => ({ ...PLAN_WORDS, link: planLink(planId) }),
  planClosed: (planId: string): PerfNotice => ({ ...PLAN_WORDS, link: planLink(planId) })
};

/** How many active people were told. Somebody whose notice failed is not counted. */
export async function sendPerfNotice(userIds: ReadonlyArray<string | null>, notice: PerfNotice): Promise<number> {
  try {
    const ids = [...new Set(userIds)].filter((id): id is string => id !== null);
    if (ids.length === 0) return 0;
    const people = await prisma.user.findMany({ where: { id: { in: ids }, ...HR_ORG_PERSON_WHERE }, select: { id: true, name: true } });
    const { title, body, link } = notice;
    let told = 0;
    await forEachInOrder(people, async (person) => {
      const vars = { name: person.name, subject: title, message: body };
      const sending = dispatchNotification({
        userId: person.id,
        category: CATEGORY,
        title,
        body,
        link,
        email: { templateKey: CATEGORY, vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path: link }) } }
      });
      await sending.then(
        () => (told += 1),
        (error: unknown) => console.error(`[hr-performance] a notice to ${person.id} failed: ${errorCodeOf(error)}`)
      );
    });
    return told;
  } catch (error) {
    console.error(`[hr-performance] a notice failed: ${errorCodeOf(error)}`);
    return 0;
  }
}

/** After the commit, without making the caller wait for the mail server. */
export function tell(userIds: ReadonlyArray<string | null>, notice: PerfNotice): void {
  runInBackground(sendPerfNotice(userIds, notice), "hr-performance");
}

/** One notice each, with a link of their own; one after another, so publishing a whole company does not flood the mail server. */
export function tellEach(items: ReadonlyArray<{ userId: string; notice: PerfNotice }>): void {
  runInBackground(
    forEachInOrder(items, async (item) => {
      await sendPerfNotice([item.userId], item.notice);
    }),
    "hr-performance"
  );
}
