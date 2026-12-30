/**
 * Notices about investigations. Each says only that there is something to look at: no title, person, chat or reason.
 *
 *   it waits       the approvers who may decide it
 *   it was decided, stopped, or its rows were changed   whoever may look at it, but not the person who did it
 *   you asked, you approved, you refused   whoever did it, always: if somebody else was signed in as them, this is how they learn of it
 *   access ends today    the asker, once, while there is no closing note
 *
 * NEVER SOMEBODY INVOLVED, and nobody is told that somebody was left out: `lookers` (people.ts) is the only source of other people's names here.
 *
 * WRITTEN TOGETHER WITH WHAT THEY TELL OF, in one transaction: a server that stops at any moment leaves both or neither, and nobody is told twice. What has no transaction
 * of its own (`once`) sets its time and writes the notices in one, and the minute's job does it when it wasn't done (upkeep.ts). The mails follow once after the commit.
 */
import { errorCodeOf } from "../../../utils/error-code.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { buddyTx, type BuddyDb } from "../tx.js";
import { mailInvestigationNotice, writeNotice, type InvestigationNotice } from "./approvers.js";
import { dbNow } from "./log.js";
import { separatePeople, type People } from "../../separate-people.js";
import { couldDecide, isAsker, lookers, type Standing } from "./people.js";

const NOT_YOU = "If this was not you, somebody else may be using your account: change your password and tell your super admins at once.";
const TEXTS = {
  WAITS: ["An investigation request waits for you", "An investigation request waits for your decision in Buddy Chat."],
  APPROVED: ["An investigation was approved", "An investigation request in Buddy Chat was approved."],
  REFUSED: ["An investigation was refused", "An investigation request in Buddy Chat was refused."],
  STOPPED: ["An investigation was stopped", "An investigation in Buddy Chat was stopped. Nothing more can be read."],
  ENDS_TODAY: ["Access to an investigation ends today", "Access to your investigation in Buddy Chat ends today. Write the closing note when the work is done."],
  DAMAGED: ["An investigation was changed outside the app", "The record of an investigation in Buddy Chat is not as the app wrote it, so nothing is shown. Please look at its log."],
  YOU_ASKED: ["You asked for an investigation", `You asked for an investigation in Buddy Chat. ${NOT_YOU}`],
  YOU_APPROVED: ["You approved an investigation request", `You approved an investigation request in Buddy Chat. ${NOT_YOU}`],
  YOU_REFUSED: ["You refused an investigation request", `You refused an investigation request in Buddy Chat. ${NOT_YOU}`]
} as const satisfies Record<string, readonly [string, string]>;
type What = keyof typeof TEXTS;
const WARNS: ReadonlySet<What> = new Set(["YOU_ASKED", "YOU_APPROVED", "YOU_REFUSED"]);

/** Inside the transaction of the change. Give what comes back to `mailNotices` after it. */
export async function writeNotices(tx: BuddyDb, list: readonly (readonly [What, readonly string[]])[]): Promise<InvestigationNotice[]> {
  const written: InvestigationNotice[] = [];
  for (const [what, userIds] of list) if (userIds.length > 0) written.push(await writeNotice(tx, { userIds: [...userIds], title: TEXTS[what][0], text: TEXTS[what][1], ...(WARNS.has(what) ? { warning: true as const } : {}) }));
  return written;
}
export function mailNotices(notices: readonly InvestigationNotice[]): void {
  for (const notice of notices) runInBackground(mailInvestigationNotice(notice), "buddy-investigations");
}

type Asked = Parameters<typeof lookers>[1];
export const idsOf = async (tx: BuddyDb, request: Asked, who: (s: Standing) => boolean): Promise<string[]> => (await lookers(tx, request)).filter(who).map((s) => s.id);
/** The super admins look at the log then. */
export const damagedNotices = async (tx: BuddyDb, request: Asked): Promise<InvestigationNotice[]> => writeNotices(tx, [["DAMAGED", await idsOf(tx, request, (s) => s.superAdmin)]]);

/** Once over all servers: whoever sets the time writes the notices with it. */
async function once(id: string, claim: "toldAt" | "remindedAt", what: What, who: (s: Standing, request: Asked & { askedBehind: string }, people: People) => boolean): Promise<void> {
  try {
    const told = await buddyTx(async (tx) => {
      const { count } = await tx.buddyInvestigation.updateMany({ where: { id, [claim]: null }, data: { [claim]: await dbNow(tx) } });
      if (count === 0) return [];
      const request = await tx.buddyInvestigation.findUniqueOrThrow({ where: { id }, select: { id: true, askedById: true, askedBehind: true, createdAt: true } });
      const all = await lookers(tx, request);
      const people = await separatePeople(tx, [request.askedById, ...all.map((s) => s.id)]);
      return writeNotices(tx, [[what, all.filter((s) => who(s, request, people)).map((s) => s.id)]]);
    }, true);
    mailNotices(told);
  } catch (error) {
    console.error(`[buddy-investigations] nobody could be told: ${errorCodeOf(error)}`);
  }
}
/** Also those who have to wait until they can decide: they are not told again when that time is over. */
export const tellAsked = (id: string): Promise<void> => once(id, "toldAt", "WAITS", (s, request, people) => couldDecide(people, s, request));
export const tellEndsToday = (id: string): Promise<void> => once(id, "remindedAt", "ENDS_TODAY", isAsker);
