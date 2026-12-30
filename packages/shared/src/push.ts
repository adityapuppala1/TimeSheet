/**
 * WHAT: the shared contract of push notifications on a device (docs/superpowers/plans/2026-12-28-installable-app.md; server:
 * services/push/, screens: components/push/).
 *
 * WHO GETS ONE is decided on the server when it is sent: the workspace's switch, the person's choices, their session on that device, and
 * whether they may still open what it is about. Nothing here is a permission check.
 *
 * A push says that there is news, and never what it is: see services/push/words.ts.
 */
import { z } from "zod";

/** The parts of the app a person can choose, each with a switch. */
export const pushAreas = ["chat", "tickets", "time", "other"] as const;
export type PushArea = (typeof pushAreas)[number];
export const PUSH_AREA_WORDS: Readonly<Record<PushArea, { title: string; help: string }>> = {
  chat: { title: "Chat", help: "Direct messages, and when somebody mentions you in a group." },
  tickets: { title: "Tickets and projects", help: "Assigned to you, comments, mentions, changes and goals." },
  time: { title: "Time, leave and approvals", help: "Timesheets, attendance, leave and requests that wait for you." },
  other: { title: "Everything else", help: "HR, hiring, security and messages from administrators." }
};

export const pushOutsideHours = ["HOLD", "SEND"] as const;
/** HOLD: nothing outside my working hours. It is not sent later: the bell and the chat list have it. */
export type PushOutsideHours = (typeof pushOutsideHours)[number];

export interface PushChoices extends Record<PushArea, boolean> {
  /** Say who wrote a chat message. Other people can read a locked phone. */
  showNames: boolean;
  outsideHours: PushOutsideHours;
}
export const PUSH_DEFAULT_CHOICES: Readonly<PushChoices> = { chat: true, tickets: true, time: true, other: true, showNames: false, outsideHours: "HOLD" };

/** PUT /push/choices: only what changes. */
export const pushChoicesSchema = z
  .strictObject({
    chat: z.boolean().optional(),
    tickets: z.boolean().optional(),
    time: z.boolean().optional(),
    other: z.boolean().optional(),
    showNames: z.boolean().optional(),
    outsideHours: z.enum(pushOutsideHours, "Choose what happens outside your working hours.").optional()
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), "Nothing to change.");
export type PushChoicesInput = z.input<typeof pushChoicesSchema>;

export const PUSH_LIMITS = {
  /** For each person. One more takes the place of the one used longest ago. */
  devices: 10,
  /** Longer addresses are refused. The four services use up to about 500 characters. */
  endpointChars: 1000,
  /** A device that could not be reached for this many days is removed, */
  failingDays: 14,
  /** when it also failed within the last ones. */
  failedAgainDays: 3
} as const;

/** POST /push/devices: what PushSubscription.toJSON() gives. The browser may add `expirationTime`. */
export const pushDeviceSchema = z.object({
  endpoint: z.string().min(1).max(PUSH_LIMITS.endpointChars),
  keys: z.object({ p256dh: z.string().min(1).max(200), auth: z.string().min(1).max(100) })
});
export type PushDeviceInput = z.input<typeof pushDeviceSchema>;

/** POST /push/devices/check: does this browser's subscription still count for the person who is signed in? */
export const pushCheckSchema = z.strictObject({ endpoint: z.string().min(1).max(PUSH_LIMITS.endpointChars) });
/** OFF: end the subscription in the browser. RENEW: the server's key changed, subscribe again without asking the person. */
export type PushDeviceState = "ON" | "OFF" | "RENEW";
export interface PushCheckAnswer {
  state: PushDeviceState;
  id: string | null;
}

export interface PushDeviceView {
  id: string;
  /** "Chrome on Android 14" */
  name: string;
  addedAt: string;
  lastSentAt: string | null;
  /** This is the browser that asks. */
  here: boolean;
}

/** Why nobody gets a push. SERVER: the server has no key. OFF: the workspace's switch. */
export type PushOffReason = "SERVER" | "OFF";
/** GET /push */
export interface PushView {
  reason: PushOffReason | null;
  /** For PushManager.subscribe. null: off. */
  publicKey: string | null;
  /** This sign-in ends with the browser ("Remember me" was not ticked): notifications can't be switched on here. */
  endsWithBrowser: boolean;
  /** A sign-in unused for so many minutes ends, and its notifications with it. 0: no such limit. */
  idleMinutes: number;
  choices: PushChoices;
  devices: PushDeviceView[];
}

/** GET and PUT /push/settings, super admins */
export interface PushSettingsView {
  enabled: boolean;
  server: { ready: boolean; problem: string | null };
  people: number;
  devices: number;
}
export const pushSettingsSchema = z.strictObject({ enabled: z.boolean("Say whether push notifications are on.") });

/** GET /app/config: public, the same for every workspace. */
export interface AppConfig {
  /** False: remove the service worker and everything it stored. */
  serviceWorker: boolean;
}
/** The largest name under an icon that phones show in full. */
export const APP_SHORT_NAME_CHARS = 12;
