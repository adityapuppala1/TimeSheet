/**
 * WHAT: who an announcement or a survey is for, and the settings row every small HR module has. Used by hrms-announcements.ts,
 * hrms-surveys.ts and hrms-training.ts, by the server (services/hr-audience.ts) and by the pages.
 * An audience is judged when something is shown or sent, never stored per person: somebody who moves sees what is right for them now.
 */
import { z } from "zod";
import { hrStrictObject } from "./hrms-documents.js";
import { HR_HIDDEN_CHARACTERS_MESSAGE, hasHiddenFormatting } from "./hrms-policies.js";

export const hrAudienceKinds = ["ALL", "DEPARTMENT", "SITE", "ROLE"] as const;
export type HrAudienceKind = (typeof hrAudienceKinds)[number];
export const HR_AUDIENCE_KIND_LABELS: Record<HrAudienceKind, string> = { ALL: "Everybody", DEPARTMENT: "Departments", SITE: "Sites", ROLE: "Roles" };
/** A department includes the departments under it. */
/** Under the list of roles. */
export const HR_AUDIENCE_ROLE_NOTE = "Everybody who holds one of these roles gets it, also as an extra role.";
export const HR_AUDIENCE_NOTE = "Only employees are counted. A department includes the ones under it. Somebody who joins or moves later is included from then on.";
const AUDIENCE_MAX = 100;

export const hrAudienceSchema = hrStrictObject({
  kind: z.enum(hrAudienceKinds, "Choose who it is for."),
  ids: z.array(z.string().min(1).max(191)).max(AUDIENCE_MAX, "Choose fewer, or choose everybody.")
})
  .refine((a) => new Set(a.ids).size === a.ids.length, { path: ["ids"], message: "Choose each one once." })
  .refine((a) => (a.kind === "ALL") === (a.ids.length === 0), { path: ["ids"], message: "Choose at least one, or choose everybody." });
export type HrAudience = z.infer<typeof hrAudienceSchema>;

export interface HrAudienceView extends HrAudience {
  /** "Everybody", or the names: "Sales, Support". */
  text: string;
}
export interface HrAudienceChoice {
  id: string;
  name: string;
}
export interface HrAudienceOptions {
  departments: HrAudienceChoice[];
  sites: HrAudienceChoice[];
  roles: HrAudienceChoice[];
}
/** How many people an audience has today. */
export const hrAudienceCountSchema = hrStrictObject({ audience: hrAudienceSchema });

/* ---------- Small pieces the three modules share ---------- */

const visible = (text: string) => !hasHiddenFormatting(text);
export const hrPlainText = (message: string, max: number) => z.string(message).trim().min(1, message).max(max, `Use ${max} characters or fewer.`).refine(visible, HR_HIDDEN_CHARACTERS_MESSAGE);
export const hrOptionalPlainText = (max: number) => z.string("Write some text.").trim().max(max, `Use ${max} characters or fewer.`).refine(visible, HR_HIDDEN_CHARACTERS_MESSAGE);
export const hrMoment = z.iso.datetime({ message: "Choose a date and a time." });
export const hrSeenVersion = z.number().int().min(0);
/** A body that says nothing but which version the person saw. */
export const hrVersionSchema = hrStrictObject({ version: hrSeenVersion });
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
export const hrDay = z
  .string("Choose a date.")
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.")
  .refine(isRealDay, "Choose a date.");
export const hrWholeNumber = (min: number, max: number) => z.number(`Enter ${min} to ${max}.`).int(`Enter ${min} to ${max}.`).min(min, `Enter ${min} to ${max}.`).max(max, `Enter ${min} to ${max}.`);
