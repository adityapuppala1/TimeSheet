/**
 * Mails the app must not show in any log, list, count or chart. `hr.help_update` is one plain notice on purpose: it tells people about
 * ordinary help desk news, about private reports to the committee and about changes to the committee. Shown in the email log, the
 * mails of one private report would give away that somebody wrote (a burst at one time) and who is named in it (the one committee
 * member who got none).
 *
 * `hr.survey`: a reminder goes to those who have not answered, so the list of its mails is the list of who has.
 *
 * `buddy.report`: every reviewer of reported messages gets it but the one a report is about, so the list would name that person. `buddy.mentions`: who does
 * not read their messages, and when, is nobody's business. `buddy.investigation`: whoever is involved gets none, so that they are not warned.
 * `buddy.private_device`: who uses Private chat, and when they changed their devices.
 *
 * They are left out of the totals too. A total that kept them would give them back: total minus the shown parts, read once an hour.
 */
import { Prisma } from "@prisma/client";

const PRIVATE_MAIL_TEMPLATES = ["hr.help_update", "hr.survey", "buddy.report", "buddy.investigation", "buddy.mentions", "buddy.private_device"] as const;

/** True for a real send. A test send of the template from the editor (`<key>.test`) is about nobody and stays visible. */
export const isPrivateMail = (template: string): boolean => (PRIVATE_MAIL_TEMPLATES as readonly string[]).includes(template);

/** For every read of `EmailLog` that shows, counts or groups mails. */
export const NOT_PRIVATE_MAIL = { template: { notIn: [...PRIVATE_MAIL_TEMPLATES] } } satisfies Prisma.EmailLogWhereInput;

/** The same as `NOT_PRIVATE_MAIL`, for raw SQL over `EmailLog`. */
export const notPrivateMailSql = (): Prisma.Sql => Prisma.sql`template NOT IN (${Prisma.join([...PRIVATE_MAIL_TEMPLATES])})`;
