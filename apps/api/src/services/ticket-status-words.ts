import type { TicketStatus } from "@timesheet/shared";

/** The words the app shows for the statuses (apps/web/src/components/phone/ticket/words.ts), for notices and mail. */
const WORDS: Record<TicketStatus, string> = {
  OPEN: "Open",
  IN_PROGRESS: "In progress",
  IN_REVIEW: "In review",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
  REOPENED: "Reopened"
};

/** Anything else is given back as it is: the `{{placeholder}}` of a template, or words already. */
export const ticketStatusWord = (status: string): string => (Object.hasOwn(WORDS, status) ? WORDS[status as TicketStatus] : status);
