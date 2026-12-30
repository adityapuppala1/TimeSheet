/** Passing a report to HR as a private case (services/hr-private-cases/). The case is made with the reviewer as the one who raised it: they can follow it there,
 *  and the committee can ask them. The reporter is not named in it. */
import { BUDDY_REPORT_REASON_LABELS, buddyReportHrKinds, type BuddyReportHrKind, type BuddyReportView } from "@timesheet/shared";
import { AppError } from "../../../middleware/error.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { getPrivateAccess } from "../../hr-private-cases/committee.js";
import { raisePrivateReportWith } from "../../hr-private-cases/reports.service.js";
import { isHrmsModuleOn } from "../../hrms-settings.service.js";
import { BUDDY_EXPORT_LETTERS, buddyPlainText } from "../body.js";
import type { BuddyDb } from "../tx.js";
import type { Reviewer } from "./who.js";

/** The kinds HR has a committee for now. None when HR does not use private cases, or can't be asked. */
export async function hrKindsFor(reviewer: Pick<Reviewer, "id">): Promise<BuddyReportHrKind[]> {
  try {
    if (!(await isHrmsModuleOn("helpdesk"))) return [];
    const { kinds } = await getPrivateAccess(reviewer.id);
    return buddyReportHrKinds.filter((kind) => kinds.includes(kind));
  } catch (error) {
    console.error(`[buddy-reports] asking about private cases failed: ${errorCodeOf(error)}`);
    return [];
  }
}

const DETAILS_MOST = 10_000;
const when = (at: string): string => `${at.slice(0, 16).replace("T", " ")} UTC`;
/** Says itself that something is missing. On a line of its own, and never with the mark that the lines of a private text have: such a text can't imitate it. */
function cut(text: string, most: number, note: string): string {
  if (text.length <= most) return text;
  // Not through the middle of a character that takes two places.
  return `${text.slice(0, most).replace(/[\uD800-\uDBFF]$/, "")}\n${note}`;
}
const IN_REPORT = "A reviewer can open all of it on the page Buddy Chat safety, until a year after the decision.";
const cutText = (text: string, most: number, length: number) => cut(text, most, `(Cut here: the message has ${length} characters. ${IN_REPORT})`);
const REST = `(Cut here: there was more. ${IN_REPORT})`;

function whereOf({ chatKind, chatName }: BuddyReportView): string {
  if (chatKind === "GROUP") return `in the group "${chatName ?? "Group"}"`;
  return chatKind === "PRIVATE" ? "in a private chat between two people, whose text the server did not have before the report" : "in a chat between two people";
}
const NOT_PROVEN = {
  NOT_PROVEN: "Not proven: the reporter sent this text, and it can't be checked.",
  NO_TRACE: "Not proven: the reporter sent this text. The server has no trace of such a message: it may never have been sent, or the server lost its entry when a backup was put back."
};
/** The time of a private message without a proof is one more thing the reporter's device sent in. */
const isClaimed = (report: BuddyReportView, copy: BuddyReportView["message"]) => report.chatKind === "PRIVATE" && copy.proof !== "PROVEN";
const AS_GIVEN = " (time as given by the reporter)";
const ANY_LINE_END = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
/** Of a private message: whether it is proven, and then the text with a mark before each line. So a text that says itself that it was proven, or that somebody else wrote the next line, is
 *  seen to be only a text. */
function quoted({ text, proof }: BuddyReportView["message"], who: string, most: number): string {
  if (typeof text !== "string") return ": (no longer available)";
  const said = proof === "PROVEN" ? `Proven: this is what the device of ${who} sent.` : NOT_PROVEN[proof ?? "NOT_PROVEN"];
  const marked = text.split(ANY_LINE_END).map((line) => "> " + line);
  return `. ${said}\n${cutText(marked.join("\n"), most, text.length)}`;
}

function details(report: BuddyReportView, why: string): string {
  const said = (copy: BuddyReportView["message"], most: number) => {
    const who = copy.from === "AUTHOR" ? report.author.name : `Person ${copy.from}`;
    if (report.chatKind === "PRIVATE") return `${who}, ${when(copy.sentAt)}${isClaimed(report, copy) ? AS_GIVEN : ""}${quoted(copy, who, most)}`;
    if (copy.html === null) return `${who}, ${when(copy.sentAt)}: (no longer available)`;
    const text = buddyPlainText(copy.html, BUDDY_EXPORT_LETTERS);
    return `${who}, ${when(copy.sentAt)}: ${cutText(text, most, text.length)}`;
  };
  const parts = [
    "Passed on by a reviewer of reported messages in Buddy Chat. The person who reported it is not named here; the reviewer can be asked.",
    `The reviewer writes: ${why}`,
    `Reported as: ${BUDDY_REPORT_REASON_LABELS[report.reason]}, on ${when(report.at)}, ${whereOf(report)}.`,
    `The reported message:\n${said(report.message, 4_000)}`,
    ...(report.earlier.length > 0 ? [`Before it:\n${report.earlier.map((copy) => said(copy, 500)).join("\n")}`] : [])
  ];
  return cut(parts.join("\n\n"), DETAILS_MOST - REST.length - 1, REST);
}

const notTaken = () => new AppError(409, "HR can't take this as a private case at the moment. Nothing was stored.", { code: "BUDDY_REPORT_HR_CLOSED" });
/** Refusals of the private cases that become this one. That nobody could read the case is not said: the reviewer could guess from it who made the report. */
const NOT_TAKEN = new Set(["HR_PRIVATE_CLOSED_KIND", "HR_PRIVATE_NO_READER"]);

/** `decide` stores the decision in the transaction of the case, so there are both or neither. It answers who reported the message: a reporter who is on the committee never
 *  reads the case, and nothing in it says why. */
export async function raiseHrCase(reviewer: Reviewer, report: BuddyReportView, kind: BuddyReportHrKind, why: string, decide: (tx: BuddyDb) => Promise<string[]>): Promise<void> {
  if (!(await hrKindsFor(reviewer)).includes(kind)) throw notTaken();
  // `active: false` is somebody who left. They can still be named; an account that is gone altogether can't.
  const day = report.message.sentAt.slice(0, 10);
  const happenedOn = isClaimed(report, report.message) ? `${day} (as given by the reporter)` : day;
  const raised = { kind, aboutIds: [report.author.id], aboutText: "", happenedOn, details: details(report, why), understood: true };
  try {
    await raisePrivateReportWith({ id: reviewer.id, role: reviewer.role, ip: reviewer.ip }, raised, decide);
  } catch (error) {
    if (error instanceof AppError && NOT_TAKEN.has(error.code ?? "")) throw notTaken();
    throw error;
  }
}
