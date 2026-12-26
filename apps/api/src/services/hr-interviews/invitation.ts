/**
 * The calendar file of an interview invitation (programme phase 4 D7), RFC 5545 and 5546. Pure. One event per interview, one attendee
 * per file: nobody learns another person's address from it. Times are UTC, so no zone definition can be wrong.
 */
import { foldIcsLine, icsEscape } from "@timesheet/shared";
import type { MailAttachment } from "../mail.service.js";

export interface HrInvitation {
  interviewId: string;
  method: "REQUEST" | "CANCEL";
  sequence: number;
  startsAt: Date;
  endsAt: Date;
  summary: string;
  description: string;
  location: string;
  organiser: { name: string; email: string | null };
  attendee: { name: string; email: string };
}

const stampOf = (at: Date) => `${at.toISOString().replaceAll(/[-:]/g, "").slice(0, 15)}Z`;
/** A quoted parameter value: without quotes and line ends nothing can end it early. */
const param = (text: string) => `"${text.replaceAll(/["\p{Cc}]/gu, " ").trim()}"`;
const address = (email: string) => email.replaceAll(/[\s\p{Cc};,"<>]/gu, "");

export function buildHrInvitation(i: HrInvitation, now: Date = new Date()): MailAttachment {
  const cancelled = i.method === "CANCEL";
  // A workspace whose sender cannot be read: the form calendars use for "no address".
  const organiser = i.organiser.email === null ? "invalid:nomail" : `mailto:${address(i.organiser.email)}`;
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TimeSphere//Interviews//EN",
    "CALSCALE:GREGORIAN",
    `METHOD:${i.method}`,
    "BEGIN:VEVENT",
    `UID:interview-${i.interviewId}@timesphere`,
    `SEQUENCE:${i.sequence}`,
    `DTSTAMP:${stampOf(now)}`,
    `DTSTART:${stampOf(i.startsAt)}`,
    `DTEND:${stampOf(i.endsAt)}`,
    `SUMMARY:${icsEscape(i.summary)}`,
    ...(i.description === "" ? [] : [`DESCRIPTION:${icsEscape(i.description)}`]),
    ...(i.location === "" ? [] : [`LOCATION:${icsEscape(i.location)}`]),
    `STATUS:${cancelled ? "CANCELLED" : "CONFIRMED"}`,
    `ORGANIZER;CN=${param(i.organiser.name)}:${organiser}`,
    `ATTENDEE;CN=${param(i.attendee.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=FALSE:mailto:${address(i.attendee.email)}`,
    "END:VEVENT",
    "END:VCALENDAR"
  ];
  return { filename: cancelled ? "cancelled.ics" : "invitation.ics", content: `${lines.map(foldIcsLine).join("\r\n")}\r\n`, contentType: `text/calendar; charset=utf-8; method=${i.method}` };
}
