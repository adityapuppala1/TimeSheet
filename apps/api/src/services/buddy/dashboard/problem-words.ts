/** What a problem is called on the dashboard, in the bell and in the email. Plain sentences without names, titles or ids. */
import { BUDDY_FEW_PEOPLE, type BuddyAlertSettingKey, type BuddyProblemCode, type BuddySettings } from "@timesheet/shared";

/** The switch in the settings that decides whether the super admins are told. null: always. */
const ALERT_SWITCH: Record<BuddyProblemCode, BuddyAlertSettingKey | null> = {
  KEYS: "alertKeys",
  SENDS: "alertFailedSends",
  LIVE: "alertSlowUpdates",
  CLEANUP: "alertCleanUp",
  STORAGE_HIGH: "alertStorage",
  STORAGE_FULL: "alertStorage",
  SENDING: "alertUnusualSending",
  REVIEWERS: null,
  REPORTS: null,
  SCANNER: null,
  DEFINITIONS: null,
  INFECTED: null
};
export function alertIsOn(code: BuddyProblemCode, settings: BuddySettings): boolean {
  const key = ALERT_SWITCH[code];
  return key === null || settings[key] === true;
}

export interface ProblemWords {
  /** After "Buddy Chat: ". */
  title: string;
  text: string;
  todo: string;
  solved: string;
}
const WHOEVER = "Ask whoever runs the server";

const WORDS: Record<BuddyProblemCode, (amount: number | null) => ProblemWords> = {
  KEYS: () => ({
    title: "the chats can't be opened",
    text: "The keys on a server do not open this workspace's chats, so people can't use Buddy Chat there.",
    todo: `${WHOEVER} to check BUDDY_DATA_KEYS: the keys that were used before must be in it. Then restart that server.`,
    solved: "The keys open the chats again."
  }),
  SENDS: () => ({
    title: "messages fail to save",
    text: "Some messages could not be saved. People see an error and have to send them again.",
    todo: `${WHOEVER} to check the database: free disk space, its load, and the server's log.`,
    solved: "Messages are saved again."
  }),
  LIVE: () => ({
    title: "live updates are slow or stopped",
    text: "New messages take more than 10 seconds to appear, or the live connection can't be opened. No message is lost.",
    todo: `${WHOEVER} to check the load of the server and the database, and "Buddy Chat's live connection" in the deployment guide.`,
    solved: "Live updates work again."
  }),
  CLEANUP: () => ({
    title: "the nightly clean-up failed",
    text: "The nightly clean-up failed, or did not run, two nights in a row. Old messages may be kept longer than your settings say.",
    todo: `${WHOEVER} to look for "buddy-nightly" in the server's log, and to check that the server runs at 02:45.`,
    solved: "The nightly clean-up works again."
  }),
  STORAGE_HIGH: (percent) => ({
    title: "storage is filling up",
    text: percent === null ? "Chat data uses a large part of the space in your plan." : `Chat data uses about ${percent}% of the space in your plan.`,
    todo: "Keep messages for a shorter time, or choose a plan with more space.",
    solved: "Chat data uses less of the space in your plan again."
  }),
  STORAGE_FULL: () => ({
    title: "storage is full",
    text: "Chat data uses all of the space in your plan.",
    todo: "Keep messages for a shorter time, or choose a plan with more space.",
    solved: "Chat data fits into the space of your plan again."
  }),
  SENDING: (people) => ({
    title: "unusual sending",
    text: `${people === null || people < BUDDY_FEW_PEOPLE ? "Fewer than 5" : people} people reached the sending limit in 10 or more minutes of an hour.`,
    todo: "It can be a script, or a limit that is too low for how your teams work. The limit is \"Messages per person each minute\" in the settings.",
    solved: "Nobody reached the sending limit that often in the last hour."
  }),
  REVIEWERS: (waiting) => ({
    title: "nobody can review reported messages",
    text: waiting ? "A reported message waits, and none of the reviewers can decide it." : "No super admin has an active employee account, and nobody else is chosen to review reported messages.",
    todo: "Add another reviewer under Safety in the Buddy Chat settings.",
    solved: "Somebody can review reported messages again."
  }),
  REPORTS: (count) => ({
    title: "reported messages are waiting",
    text: count === null || count === 1 ? "A reported message has waited for more than two days." : `${count} reported messages have waited for more than two days.`,
    todo: "Ask the reviewers to look at them, or choose more reviewers in the Buddy Chat settings.",
    solved: "No reported message has waited for more than two days."
  }),
  // 1: it answers, and does not find what it must.
  SCANNER: (failed) => ({
    title: "files can't be checked",
    text: failed === 1 ? "The virus scanner does not find what it must find, so no files can be sent." : "The virus scanner can't be reached. Files that people send wait until it is back.",
    todo: `${WHOEVER} to look at the scanner. What to do is under Files on the dashboard, and under "Virus scanning" in the deployment guide.`,
    solved: "Files are checked again."
  }),
  DEFINITIONS: (days) => ({
    title: "the virus definitions are old",
    text: `The virus scanner's definitions are ${days === null ? "more than 3" : days} days old, so it may miss new viruses.`,
    todo: `${WHOEVER} to check that the scanner can reach the internet for its updates.`,
    solved: "The virus definitions are up to date again."
  }),
  INFECTED: () => ({
    title: "something harmful was found in a file",
    text: "The virus scanner found something harmful in a file somebody sent or uploaded in the last day. The file was destroyed or closed, and nobody can open it.",
    todo: "The person was told in the chat. Remind people to be careful with files from outside. If it happens again, ask whoever looks after your computers to check them.",
    solved: "Nothing harmful was found in the last day."
  })
};
export const problemWords = (code: BuddyProblemCode, amount: number | null): ProblemWords => WORDS[code](amount);
