/**
 * `BUDDY_PRIVATE_TRIAL`: "<workspace>:<last day>". A test server may try Private chat with one workspace, for a limited time, before an outside team has
 * reviewed it. Whether it runs is decided at every request (services/buddy/private/mode.ts); here is only how the variable is read.
 *
 * Any value that can't be read, and a day too far ahead, stops the server at start: a trial that was typed wrongly must not look like one that works. A day
 * that is over is fine, so that a server can still be restarted after its trial.
 */
import { BUDDY_PRIVATE_REVIEW, BUDDY_PRIVATE_TRIAL_LIMITS } from "@timesheet/shared";

export interface PrivateTrial {
  slug: string;
  /** Its last day, YYYY-MM-DD, in the server's time zone. */
  until: string;
}

const FORM = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?):(\d{4}-\d{2}-\d{2})$/;
const DAY_MS = 86_400_000;
const isDay = (day: string): boolean => {
  const at = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day;
};

/** null when it is not set, or can't be read. */
export function parsePrivateTrial(raw: string | undefined): PrivateTrial | null {
  const parts = FORM.exec(raw?.trim() ?? "");
  return parts && isDay(parts[2]) ? { slug: parts[1], until: parts[2] } : null;
}

/** ONLY A SERVER FOR DEVELOPMENT MAY TRY IT, and it has to say so exactly: any other word, "prod", "staging" or "Production" as well, counts as a live one. Without NODE_ENV
 *  it is a development server (config/env.ts). APP_ENV names the file of settings that is used, and the one of a live server closes it whatever NODE_ENV says.
 *  The only place that decides this. */
export const mayTryPrivateChat = (server: TrialServer): boolean => ["development", "test"].includes(server.NODE_ENV) && server.APP_ENV?.trim().toLowerCase() !== "production";
export interface TrialServer {
  NODE_ENV: string;
  APP_ENV?: string;
}

/** `today`: YYYY-MM-DD in the same time zone. */
export const trialIsTooLong = (until: string, today: string): boolean => Date.parse(until) - Date.parse(today) > BUDDY_PRIVATE_TRIAL_LIMITS.daysAhead * DAY_MS;

/** null when it is fine or absent; otherwise one plain sentence for the boot error. */
export function privateTrialProblem(raw: string | undefined, today: string): string | null {
  if (raw === undefined) return null;
  const trial = parsePrivateTrial(raw);
  if (!trial) return 'BUDDY_PRIVATE_TRIAL must be "<workspace>:<last day>", such as "acme:2027-03-31".';
  return trialIsTooLong(trial.until, today) ? `BUDDY_PRIVATE_TRIAL ends too late: its last day can be at most ${BUDDY_PRIVATE_TRIAL_LIMITS.daysAhead} days ahead.` : null;
}

/** Whether people of this workspace can have private chat devices on this server: it is reviewed, or a trial names the workspace, also one that ended (its
 *  devices stay). The password reset dialogs warn only then. Whether it runs now is another question: services/buddy/private/mode.ts. */
export function privateChatPossible(slug: string, server: TrialServer & { BUDDY_PRIVATE_TRIAL?: string }, reviewed = BUDDY_PRIVATE_REVIEW !== null): boolean {
  const trial = mayTryPrivateChat(server) ? parsePrivateTrial(server.BUDDY_PRIVATE_TRIAL) : null;
  return reviewed || (trial !== null && trial.slug === slug);
}
