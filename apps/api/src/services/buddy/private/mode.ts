/**
 * May Private chat run here now? Asked at every request, and kept nowhere. The browser only shows the answer.
 *
 * NOT ON A LIVE SERVER BEFORE THE OUTSIDE REVIEW. Until BUDDY_PRIVATE_REVIEW is filled, which only a release of the product does, it runs only as a
 * trial: for the workspace and up to the day of BUDDY_PRIVATE_TRIAL, only on a server for development (mayTryPrivateChat), and only while the workspace is small. A plan, an
 * exception, a setting or a role can close it, and none of them can open it. That stops a mistake; it does not stop whoever runs the server.
 *
 * Two questions, one after the other:
 *   the room      what this server allows this workspace (privateRoom)
 *   the person    what plan, setting, role and account leave of it (privateModeOf). Whoever set it up before can go on reading: STOPPED.
 */
import { BUDDY_ACCOUNT_TYPE, BUDDY_NOT_READY, BUDDY_PRIVATE_REVIEW, BUDDY_PRIVATE_TRIAL_LIMITS, type BuddyLock, type BuddyPrivateMode, type BuddyPrivateReview, type BuddyPrivateStop } from "@timesheet/shared";
import { mayTryPrivateChat, parsePrivateTrial, trialIsTooLong, type PrivateTrial } from "../../../config/buddy-private-trial.js";
import { env } from "../../../config/env.js";
import { prisma } from "../../../config/prisma.js";
import { requireTenantContext } from "../../../config/tenant-context.js";
import { platformDayKey } from "../../../utils/platform-time.js";
import { ACTIVE_PERSON_WHERE } from "../../people-visibility.service.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../../workspace-metrics.js";
import type { BuddyDb } from "../tx.js";

/** NOT_REVIEWED: no review, and no trial for this workspace on this server. */
export type PrivateRoomClosed = "NOT_REVIEWED" | "TRIAL_ENDED" | "TRIAL_FULL" | "PULLED_BACK";
export interface PrivateRoom {
  mode: Exclude<BuddyPrivateMode, "STOPPED">;
  /** null exactly when `mode` is not OFF. */
  closed: PrivateRoomClosed | null;
  /** Of this workspace, also after it ended or while there are too many people. */
  trial: PrivateTrial | null;
}
export const NO_PRIVATE_ROOM: PrivateRoom = { mode: "OFF", closed: "NOT_REVIEWED", trial: null };

export interface PrivateRoomFacts {
  review: Readonly<BuddyPrivateReview> | null;
  /** `privateChats` is in BUDDY_NOT_READY. */
  notReady: boolean;
  nodeEnv: string;
  appEnv: string | undefined;
  /** BUDDY_PRIVATE_TRIAL as it is set. */
  trial: string | undefined;
  slug: string;
  /** YYYY-MM-DD in the server's time zone. */
  today: string;
}

/** `countPeople` is asked only when everything else allows a trial. */
export async function privateRoomOf(facts: PrivateRoomFacts, countPeople: () => Promise<number>): Promise<PrivateRoom> {
  if (facts.review !== null) return facts.notReady ? { mode: "OFF", closed: "PULLED_BACK", trial: null } : { mode: "ON", closed: null, trial: null };
  const trial = parsePrivateTrial(facts.trial);
  if (!trial || trial.slug !== facts.slug || !mayTryPrivateChat({ NODE_ENV: facts.nodeEnv, APP_ENV: facts.appEnv }) || trialIsTooLong(trial.until, facts.today)) return NO_PRIVATE_ROOM;
  if (facts.today > trial.until) return { mode: "OFF", closed: "TRIAL_ENDED", trial };
  if ((await countPeople()) > BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax) return { mode: "OFF", closed: "TRIAL_FULL", trial };
  return { mode: "TRIAL", closed: null, trial };
}

const activeEmployees = (db: BuddyDb): Promise<number> => db.user.count({ where: { ...ACTIVE_PERSON_WHERE, accountType: BUDDY_ACCOUNT_TYPE, NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } } } });

/** What this server allows the workspace of this request, now. */
export function privateRoom(db: BuddyDb = prisma): Promise<PrivateRoom> {
  const facts = { review: BUDDY_PRIVATE_REVIEW, notReady: BUDDY_NOT_READY.privateChats !== undefined, nodeEnv: env.NODE_ENV, appEnv: env.APP_ENV, trial: env.BUDDY_PRIVATE_TRIAL, slug: requireTenantContext().orgSlug, today: platformDayKey(new Date()) };
  return privateRoomOf(facts, () => activeEmployees(db));
}

export interface PrivatePersonFacts {
  room: PrivateRoom;
  /** The plan has Buddy Chat and Private chat. */
  inPlan: boolean;
  /** Buddy Chat and Private chat are both switched on. */
  switchedOn: boolean;
  /** The role or the kind of account may not use one of the two. */
  refused: boolean;
}
export interface PrivateStanding {
  mode: BuddyPrivateMode;
  /** Only while STOPPED. */
  reason: BuddyPrivateStop | null;
}
const OFF: PrivateStanding = { mode: "OFF", reason: null };
/** Of a room that is closed. There is no trial any more: for whoever used it, it ended. */
const STOPS: Record<PrivateRoomClosed, BuddyPrivateStop> = { NOT_REVIEWED: "TRIAL_ENDED", TRIAL_ENDED: "TRIAL_ENDED", TRIAL_FULL: "TRIAL_FULL", PULLED_BACK: "PULLED_BACK" };

function stopOf({ room, inPlan, switchedOn }: PrivatePersonFacts): BuddyPrivateStop | null {
  if (room.closed !== null) return STOPS[room.closed];
  if (!inPlan) return "PLAN";
  return switchedOn ? null : "SETTING";
}

/** `hasDevice`: the person has a device that waits or is active. Asked only when it can make a difference. */
export async function privateModeOf(facts: PrivatePersonFacts, hasDevice: () => Promise<boolean>): Promise<PrivateStanding> {
  if (facts.refused) return OFF;
  const reason = stopOf(facts);
  if (reason === null) return { mode: facts.room.mode, reason: null };
  return (await hasDevice()) ? { mode: "STOPPED", reason } : OFF;
}

const TRIAL_FULL = `The trial of Private chat is for workspaces with up to ${BUDDY_PRIVATE_TRIAL_LIMITS.peopleMax} active employees. This one has more.`;
/** Why the switch can't be turned on, as far as this server goes. The plan is asked after it. */
export function privateRoomLock({ closed }: PrivateRoom): BuddyLock | null {
  if (closed === null) return null;
  const said = { TRIAL_ENDED: "The trial of Private chat has ended.", TRIAL_FULL, NOT_REVIEWED: undefined, PULLED_BACK: undefined }[closed];
  return { by: "LATER", reason: said ?? BUDDY_NOT_READY.privateChats ?? "Private chat is not available yet." };
}
