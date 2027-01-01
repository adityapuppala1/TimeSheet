/** One notice from the announcements, survey, training or outside-services module: the bell, and the email unless the module leaves it out. */
import { prisma } from "../config/prisma.js";
import { errorCodeOf } from "../utils/error-code.js";
import { templates } from "./mail-templates.js";
import { dispatchNotification } from "./notify.service.js";

export type HrNoticeCategory = "hr.announcement" | "hr.survey" | "hr.training" | "hr.service" | "hr.benefits" | "hr.salary";
export interface HrNotice {
  title: string;
  body: string;
  link: string;
  email: boolean;
  /** One more line, for the email only. */
  emailNote?: string;
}

export async function sendHrNotice(category: HrNoticeCategory, person: { id: string; name: string }, { title, body, link, email, emailNote }: HrNotice): Promise<void> {
  const vars = { name: person.name, subject: title, message: emailNote ? `${body}\n${emailNote}` : body };
  const mail = { templateKey: category, vars, fallback: { subject: title, html: templates.hrNotice({ ...vars, path: link }) } };
  await dispatchNotification({ userId: person.id, category, title, body, link, ...(email ? { email: mail } : {}) });
}

/** The clock of the database may be a little behind. */
const SLACK_MS = 2_000;
const TRIES = 2;
/**
 * The same, for a caller that has claimed the message: true once it is in the person's bell. What fails is tried once more, unless the
 * bell already holds it: then only the mail failed, and trying again would double the notice. False: nothing arrived, so the caller
 * gives the claim back and the next round sends it.
 */
export async function deliverHrNotice(category: HrNoticeCategory, person: { id: string; name: string }, notice: HrNotice): Promise<boolean> {
  const since = new Date(Date.now() - SLACK_MS);
  const where = { userId: person.id, category, link: notice.link, title: notice.title, createdAt: { gte: since } };
  for (let i = 0; i < TRIES; i += 1) {
    try {
      await sendHrNotice(category, person, notice);
      return true;
    } catch (error) {
      console.error(`[${category}] a notice failed: ${errorCodeOf(error)}`);
      if ((await prisma.notification.count({ where })) > 0) return true;
    }
  }
  return false;
}

/** What is over or taken back leaves the bell, for everybody or for `userIds`. A mail that is out can't be called back. */
export async function clearHrNotices(category: HrNoticeCategory, link: string, userIds?: readonly string[]): Promise<void> {
  await prisma.notification.deleteMany({ where: { category, link, ...(userIds ? { userId: { in: [...userIds] } } : {}) } });
}
/** Who has it in their bell. */
export const hrNoticeReaders = async (category: HrNoticeCategory, link: string): Promise<string[]> => (await prisma.notification.findMany({ where: { category, link }, select: { userId: true }, distinct: ["userId"] })).map((n) => n.userId);
