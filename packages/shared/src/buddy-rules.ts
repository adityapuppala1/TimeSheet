/**
 * WHAT: the rules of Buddy Chat, which each person accepts once before they write anything. The app stores ask for them wherever people write to each other.
 * Server: services/buddy/rules.ts. Screen: apps/web/src/components/buddy/ChatRules.tsx.
 *
 * A CHANGE OF MEANING needs a higher BUDDY_RULES_VERSION: then everybody is asked again. A corrected typing error does not.
 */
import { z } from "zod";

export const BUDDY_RULES_VERSION = 1;
/** The code of a refusal: this person has not accepted the rules as they are now. */
export const BUDDY_RULES_CODE = "BUDDY_RULES";

export const BUDDY_RULES = [
  { title: "Be respectful", text: "No threats, bullying, harassment or hate. There is no tolerance for them here." },
  { title: "Keep it fit for work", text: "Don't send sexual, violent or illegal content." },
  { title: "Protect other people", text: "Don't share passwords, or private details about somebody without their permission." },
  { title: "Speak up", text: "You can report a message or block a person at any time. Your workspace's reviewers look at reports and can remove a message." }
] as const;

/** PUT /buddy/rules: the version that was on the screen. */
export const buddyRulesSchema = z.strictObject({ version: z.literal(BUDDY_RULES_VERSION, "The rules changed. Reload the page to read them.") });
export type BuddyRulesInput = z.input<typeof buddyRulesSchema>;
