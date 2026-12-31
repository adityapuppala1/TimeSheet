/**
 * From a verdict to a message. One row for each kind of problem (model BuddyAlert) decides, never the memory of a server:
 *
 *   - every step is one conditional UPDATE, and only the server whose UPDATE changed the row goes on. So of two servers one tells;
 *   - told when it begins, but at most once a day for each kind of problem: also one that is solved and comes back is told again a day after the last
 *     message at the earliest. Until then the dashboard shows it. With its switch off nobody is told, but it is still recorded and shown;
 *   - solved only when it has looked solved for QUIET_MS without a break. Then one message, if this time there had been one about the problem.
 *
 * REPORTED MESSAGES (`only` in the verdict): a super admin whom a report concerns must not learn of it from an alert. So these go to the ones who may know of it, each with
 * their own number, nobody is told when it is solved, and their emails are in no list of sent emails (private-mail.ts): it would show who got none.
 *
 * AT MOST ONCE: a server that stops between taking the turn and sending leaves a message unsent. The next one comes a day later, and the dashboard shows the
 * problem all the time. Sending twice would be the other choice.
 */
import type { Prisma } from "@prisma/client";
import { buddyProblemCodes, type BuddyProblemCode, type BuddySettings } from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { errorCodeOf } from "../../../utils/error-code.js";
import { templates } from "../../mail-templates.js";
import { dispatchNotification } from "../../notify.service.js";
import { activeSuperAdmins } from "../reports/reviewers.js";
import { alertIsOn, problemWords } from "./problem-words.js";
import type { Verdict } from "./verdicts.js";

const QUIET_MS = 30 * 60_000;
const TELL_AGAIN_MS = 24 * 60 * 60_000;
const LINK = "/app/settings?tab=buddy&section=health";

/* ---------- Telling ---------- */

interface Words {
  title: string;
  text: string;
  todo: string;
}
type Email = NonNullable<Parameters<typeof dispatchNotification>[0]["email"]>;
const openEmail = ({ title, text, todo }: Words): Email => ({ templateKey: "buddy.alert", vars: { title, text, todo }, fallback: { subject: title, html: templates.buddyAlert({ title, text, todo }) } });
/** About reported messages. The template is one of those no list shows. */
const privateEmail = ({ title, text, todo }: Words): Email => {
  const vars = { title, text: `${text} ${todo}`.trim() };
  return { templateKey: "buddy.report", vars, fallback: { subject: title, html: templates.buddyReport(vars) } };
};

/** How many were told. */
async function tell(people: Iterable<string>, wordsFor: (personId: string) => Words, emailOf = openEmail): Promise<number> {
  let told = 0;
  for (const id of people) {
    const words = wordsFor(id);
    const { title, text, todo } = words;
    try {
      await dispatchNotification({
        userId: id,
        category: "buddy.alert",
        title,
        body: `${text} ${todo}`.trim(),
        link: LINK,
        email: emailOf(words)
      });
      told += 1;
    } catch (error) {
      console.error(`[buddy-watch] a notice could not be written: ${errorCodeOf(error)}`);
    }
  }
  return told;
}

/** What each super admin is told and shown for themselves. */
export const ABOUT_REPORTS: ReadonlySet<string> = new Set<BuddyProblemCode>(["REVIEWERS", "REPORTS"]);

/* ---------- One kind of problem ---------- */

type Row = Prisma.BuddyAlertGetPayload<object>;
const change = async (where: Prisma.BuddyAlertWhereInput, data: Prisma.BuddyAlertUpdateManyMutationInput): Promise<boolean> => (await prisma.buddyAlert.updateMany({ where, data })).count === 1;

/** What is kept in `amount` for the sentence. Of live updates it is whether deliveries were slow at any time since it began (1), or updates only stopped (0). */
function amountOf(code: BuddyProblemCode, row: Row | undefined, { amount, slow }: Verdict): number | null {
  if (code !== "LIVE") return amount ?? null;
  return slow || (row?.state === "OPEN" && row.amount !== 0) ? 1 : 0;
}
/** Quiet does not show that slow deliveries are fast again. It counts as not known then. */
const isNow = (row: Row | undefined, { is, quiet }: Verdict): Verdict["is"] => (is === "GOOD" && quiet && row?.amount !== 0 ? "UNKNOWN" : is);

function wordsOf(code: BuddyProblemCode, amount: number | null): Words {
  const { title, text, todo } = problemWords(code, amount);
  return { title: `Buddy Chat: ${title}`, text, todo };
}

async function itIsThere(code: BuddyProblemCode, row: Row | undefined, amount: number | null, only: Verdict["only"], alertOn: boolean, now: Date): Promise<void> {
  const begins = { state: "OPEN", since: now, lastBadAt: now, goodSince: null, amount };
  if (!row) await prisma.buddyAlert.createMany({ data: [{ code, ...begins }], skipDuplicates: true });
  else if (row.state === "OPEN") await change({ code, state: "OPEN" }, { lastBadAt: now, goodSince: null, amount });
  // Solved and back, or paused: it begins now. When anybody was last told of this kind stays (`toldAt`).
  else await change({ code, state: row.state }, begins);
  if (!alertOn || only?.size === 0) return;
  const mine = await change({ code, state: "OPEN", OR: [{ toldAt: null }, { toldAt: { lte: new Date(now.getTime() - TELL_AGAIN_MS) } }] }, { toldAt: now });
  if (!mine) return;
  const told = only ? await tell(only.keys(), (id) => wordsOf(code, only.get(id)!), privateEmail) : await tell(await activeSuperAdmins(), () => wordsOf(code, amount));
  // Nobody could be told: the next check tries again.
  if (told === 0) await change({ code, state: "OPEN", toldAt: now }, { toldAt: row?.toldAt ?? null });
}

/** The quiet time begins again. */
const itIsInDoubt = (code: BuddyProblemCode) => change({ code, state: "OPEN", goodSince: { not: null } }, { goodSince: null });

async function itIsGone(code: BuddyProblemCode, row: Row, alertOn: boolean, now: Date): Promise<void> {
  if (row.state === "PAUSED") await change({ code, state: "PAUSED" }, { state: "SOLVED" });
  if (row.state !== "OPEN") return;
  if (row.goodSince === null) {
    await change({ code, state: "OPEN", goodSince: null }, { goodSince: now });
    return;
  }
  const quiet = new Date(now.getTime() - QUIET_MS);
  if (!(await change({ code, state: "OPEN", goodSince: { lte: quiet }, lastBadAt: { lte: quiet } }, { state: "SOLVED" }))) return;
  const { toldAt, since } = await prisma.buddyAlert.findUniqueOrThrow({ where: { code } });
  // Told before it began this time: that was another one, and nobody knows of this one.
  if (!alertOn || ABOUT_REPORTS.has(code) || toldAt === null || toldAt < since) return;
  const { title, solved } = problemWords(code, row.amount);
  await tell(await activeSuperAdmins(), () => ({ title: `Buddy Chat, solved: ${title}`, text: solved, todo: "" }));
}

/** One kind that fails does not keep the others from being looked at. */
export async function applyVerdicts(verdicts: Record<BuddyProblemCode, Verdict>, settings: BuddySettings, now: Date): Promise<void> {
  const rows = new Map((await prisma.buddyAlert.findMany()).map((row) => [row.code, row]));
  for (const code of buddyProblemCodes) {
    const verdict = verdicts[code];
    const row = rows.get(code);
    const is = isNow(row, verdict);
    const alertOn = alertIsOn(code, settings);
    try {
      if (is === "BAD") await itIsThere(code, row, amountOf(code, row, verdict), verdict.only, alertOn, now);
      else if (is === "DOUBT") await itIsInDoubt(code);
      else if (is === "GOOD" && row) await itIsGone(code, row, alertOn, now);
    } catch (error) {
      console.error(`[buddy-watch] checking ${code} failed: ${errorCodeOf(error)}`);
    }
  }
}

export const openProblems = (): Promise<Row[]> => prisma.buddyAlert.findMany({ where: { state: "OPEN" } });
