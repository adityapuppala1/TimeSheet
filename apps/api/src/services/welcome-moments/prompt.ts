/**
 * Asking AI for the design of one holiday: the prompt, the answer's shape and its check. A leaf: ai.service.ts and ai-prompt.service.ts import it.
 *
 * The holiday's name (an imported calendar can hold any text) and the admin's wish stand between tags as data, and only the instructions above
 * them can be edited. Whatever the answer is, acceptHolidayDesign keeps it only when it is a whole recipe from the fixed lists.
 */
import {
  checkHolidayRecipe,
  isSolemnHoliday,
  SOLEMN_MOTIFS,
  SOLEMN_MOTIONS,
  SOLEMN_PALETTES,
  SOLEMN_SCENES,
  WELCOME_MOTIFS,
  WELCOME_MOTIONS,
  WELCOME_PALETTE_IDS,
  WELCOME_PALETTES,
  WELCOME_SCENES,
  WELCOME_TEXT_LIMITS,
  WELCOME_TONES,
  type HolidayRecipe
} from "@timesheet/shared";
import { data, DATA_RULE, quoted } from "../hr-support-prompts.js";

export const HOLIDAY_DESIGN_FEATURE = "holiday_welcome_design";

export const HOLIDAY_DESIGN_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    scene: { type: "string", enum: [...WELCOME_SCENES] },
    palette: { type: "string", enum: [...WELCOME_PALETTE_IDS] },
    motifs: { type: "array", items: { type: "string", enum: [...WELCOME_MOTIFS] } },
    motion: { type: "string", enum: [...WELCOME_MOTIONS] },
    tone: { type: "string", enum: [...WELCOME_TONES] },
    greeting: { type: "string" },
    line: { type: "string" }
  },
  required: ["scene", "palette", "motifs", "motion", "tone", "greeting", "line"],
  additionalProperties: false
};

export const HOLIDAY_DESIGN_DEFAULT_INSTRUCTIONS = `You choose how the home screen of a workplace app greets people on one public holiday, mostly in India.
- Pick a scene, colours and pictures that people who keep this holiday would recognise and like. When you do not know the holiday, stay neutral.
- The greeting is the usual wish for that day. The line under it is one warm, simple sentence for every colleague, whether they keep the holiday or not.
- Be respectful. Make no claims about religion, history or politics, name no gods or people, and never tell anybody what to believe or do.
- A day of mourning or remembrance is solemn: quiet pictures and plain words.`;

export interface HolidayDesignRequest {
  name: string;
  wish?: string;
}

export function buildHolidayDesignPrompt(instructions: string, { name, wish }: HolidayDesignRequest): string {
  const palettes = WELCOME_PALETTE_IDS.map((id) => `${id} (${WELCOME_PALETTES[id].label.toLowerCase()})`).join(", ");
  return [
    instructions,
    "",
    "Use only these values, exactly as written:",
    `- scene: ${WELCOME_SCENES.join(", ")}`,
    `- palette: ${palettes}. Answer with the word before the bracket.`,
    `- motifs, one to ${WELCOME_TEXT_LIMITS.motifs} different ones, the main one first: ${WELCOME_MOTIFS.join(", ")}`,
    `- motion: ${WELCOME_MOTIONS.join(", ")}`,
    `- tone: ${WELCOME_TONES.join(", ")}`,
    `- greeting: at most ${WELCOME_TEXT_LIMITS.greeting} characters. line: at most ${WELCOME_TEXT_LIMITS.line} characters. Plain words: no digits, emoji, links or markup. {year} may stand for the year.`,
    `- With the tone solemn only: scene ${SOLEMN_SCENES.join(", ")}; palette ${SOLEMN_PALETTES.join(", ")}; motifs ${SOLEMN_MOTIFS.join(", ")}; motion ${SOLEMN_MOTIONS.join(", ")}. Quiet words: no "Happy" and no exclamation mark.`,
    ...(isSolemnHoliday(name) ? ["This is a solemn day: the tone is solemn."] : []),
    "",
    `Below are the name of the holiday and, if there is one, a wish for the design. ${DATA_RULE}`,
    ...data([`Holiday: ${quoted(name, 120)}`, ...(wish ? [`Wish: ${quoted(wish, WELCOME_TEXT_LIMITS.wish)}`] : [])]),
    "",
    'Output JSON only: {"scene":"...","palette":"...","motifs":["..."],"motion":"...","tone":"...","greeting":"...","line":"..."}'
  ].join("\n");
}

/** The answer as a design, or null. Numbers are refused on top of the shared check: a greeting needs none, a smuggled phone number does. */
export function acceptHolidayDesign(raw: unknown, holidayName: string): HolidayRecipe | null {
  const checked = checkHolidayRecipe(raw, holidayName);
  if (!checked.ok) return null;
  return /\p{N}/u.test(checked.recipe.greeting + checked.recipe.line) ? null : checked.recipe;
}
