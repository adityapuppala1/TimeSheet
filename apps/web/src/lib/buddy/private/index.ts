/**
 * WHAT: the only door to Private chat for the screens (components/buddy/private/). Import nothing else from this folder there, and this only from
 * files that are loaded late: C/PrivateGate.tsx is, through BuddyShell.tsx. The library itself is loaded when somebody opens Private chat.
 *
 * READ   `usePrivate`: `phase` says which screen (store.ts explains each), `server` is GET /state, `chats` has everything of each chat.
 * OPEN   `openPrivate` when the page appears. Leaving the page leaves it open, so that messages go on coming in; signing out ends it.
 * DO     Everything else below. What the person can put right is thrown as a `PrivateRefusal` (with `say`, the server's own sentence) or a
 *        `PrivateProblem` (with `code`, problem.ts). `whyOf` reads both. Sending throws nothing about the network: look at `outgoing`.
 *
 * WHOM IT IS ABOUT is said with every call: `ChatRef`, the number and the person of the entry that was on the screen. When the two don't belong together any more it is
 * refused (WRONG_CHAT), and nothing is done.
 *
 * NEVER put a text from here into a URL, a title, React Query, localStorage, another store, a log or a notice.
 */
export { NO_ANSWER, OTHER_PERSON, PrivateRefusal } from "./refusal";
export {
  checkAgain,
  deleteForBoth,
  discard,
  findPeople,
  goOn,
  joinDiffers,
  joining,
  joinMatches,
  keyChanges,
  numbersDiffer,
  numbersMatch,
  onArrived,
  openChatWith,
  openPrivate,
  removeDevice,
  repliedTo,
  reportable,
  retry,
  securityNumberOf,
  sendText,
  setUp,
  showChat,
  startAgain,
  useHere,
  type ChatRef,
  type JoiningNumber,
  type KeyChanges,
  type MessageRef,
  type Reportable,
  type SecurityNumber
} from "./engine";
export type { Contact, Joining } from "./olm";
export type { PrivateLine } from "./order";
export { PrivateProblem, type PrivateProblemCode } from "./problem";
export type { Arrived } from "./receiving";
export type { KeptMessage, SawRow } from "./rows";
export { usePrivate, type PrivateChat, type PrivateOutgoing, type PrivatePhase, type PrivateStore, type PrivateWhy } from "./store";

import { PrivateRefusal } from "./refusal";
import { PrivateProblem } from "./problem";
import type { PrivateWhy } from "./store";

/** The code of what was thrown, or null when it was something else. */
export const whyOf = (error: unknown): PrivateWhy | null => (error instanceof PrivateRefusal || error instanceof PrivateProblem ? error.code : null);
