/**
 * Settings, People (HR), Welcome moments on Home: the holidays with their designs, changing one, and drafts made by AI.
 *
 * A draft is shown to nobody until an admin accepts it, and only the draft that was on their screen (`updatedAt`). One draft a holiday is made
 * at a time: whoever sets `aiUntil` makes it, and a process that died is not waited for longer than that.
 */
import { Prisma, type HolidayWelcome } from "@prisma/client";
import { builtInFor, checkHolidayRecipe, isSolemnHoliday, WELCOME_AI_AT_ONCE, type HolidayRecipe, type HolidayWelcomeCard, type WelcomeMomentsAdmin } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { draftHolidayDesign, getEnabledProviderConfigs, getGlobalAISettings, resolveApiKey } from "../ai.service.js";
import { getAttendanceSettings } from "../attendance-settings.service.js";
import { audit } from "../audit.service.js";
import { isHrProviderStop } from "../hr-ai-provider.js";
import { calendarHolidays, storedRecipe, type CalendarHoliday } from "./designs.js";
import { acceptHolidayDesign } from "./prompt.js";

const MINUTE = 60_000;
/** Longer than one answer takes, so a slow one is not started twice. Also how long a card says "creating" after the server stopped. */
const ONE_DRAFT_MS = 5 * MINUTE;
const NO_DESIGN = "AI gave no design that can be used. Try again, or choose the design yourself.";
const NOT_KEPT = "The design could not be saved. Try again later.";
const NO_ANSWER = "AI did not answer. Nothing was changed. Try again later.";

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "P2002";
const json = (recipe: HolidayRecipe) => recipe as unknown as Prisma.InputJsonValue;
const sourceOf = (row: HolidayWelcome): HolidayWelcomeCard["source"] => (row.source === "AI" ? "AI" : "ADMIN");

function cardOf(holiday: CalendarHoliday, row: HolidayWelcome | undefined, now: Date): HolidayWelcomeCard {
  const { title } = holiday;
  const own = storedRecipe(row?.liveRecipe, title);
  return {
    key: holiday.key,
    title,
    dates: holiday.dates,
    enabled: row?.enabled ?? true,
    source: row && own ? sourceOf(row) : "BUILT_IN",
    recipe: own ?? builtInFor(title).recipe,
    generic: !own && !holiday.known,
    draft: storedRecipe(row?.draftRecipe, title),
    creating: Boolean(row?.aiUntil && row.aiUntil > now),
    problem: row?.aiProblem ?? null,
    hasBuiltIn: holiday.known,
    solemn: isSolemnHoliday(title),
    updatedAt: row?.updatedAt.toISOString() ?? null
  };
}

async function cards(now: Date): Promise<Array<{ holiday: CalendarHoliday; card: HolidayWelcomeCard }>> {
  const holidays = await calendarHolidays(now);
  const rows = await prisma.holidayWelcome.findMany({ where: { key: { in: holidays.map((h) => h.key) } } });
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return holidays.map((holiday) => ({ holiday, card: cardOf(holiday, byKey.get(holiday.key), now) }));
}

async function aiOff(): Promise<string | null> {
  const ai = await getGlobalAISettings();
  if (!ai.aiEnabled) return "AI is switched off for this workspace.";
  if (!ai.holidayWelcomeDesignsEnabled) return "Holiday designs by AI are switched off in Workspace settings, AI.";
  // Only Anthropic can't do without a key: a model of the company's own often has none.
  const usable = (await getEnabledProviderConfigs()).some((c) => c.provider !== "ANTHROPIC" || resolveApiKey(c) !== "");
  return usable ? null : "No AI provider is set up yet. A super admin can add one in Workspace settings, AI.";
}

export async function welcomeMomentsAdmin(now = new Date()): Promise<WelcomeMomentsAdmin> {
  const [settings, off, list] = await Promise.all([getAttendanceSettings(), aiOff(), cards(now)]);
  return {
    ownDayWelcomeEnabled: settings.ownDayWelcomeEnabled,
    holidayWelcomeEnabled: settings.holidayWelcomeEnabled,
    celebrationsEnabled: settings.celebrationsEnabled,
    aiOff: off,
    holidays: list.map((c) => c.card)
  };
}

/** Only a holiday that stands in a calendar has a design to change. */
async function holidayOf(key: string, now: Date): Promise<CalendarHoliday> {
  const holiday = (await calendarHolidays(now)).find((h) => h.key === key);
  if (!holiday) throw new AppError(404, "This holiday is in no calendar of this or the next year.", { code: "HOLIDAY_NOT_FOUND" });
  return holiday;
}

async function cardNow(holiday: CalendarHoliday): Promise<HolidayWelcomeCard> {
  return cardOf(holiday, (await prisma.holidayWelcome.findUnique({ where: { key: holiday.key } })) ?? undefined, new Date());
}

async function save(actorId: string, holiday: CalendarHoliday, data: Omit<Prisma.HolidayWelcomeUncheckedCreateInput, "key" | "title">): Promise<void> {
  const change = { ...data, title: holiday.title, updatedById: actorId };
  try {
    await prisma.holidayWelcome.upsert({ where: { key: holiday.key }, update: change, create: { key: holiday.key, ...change } });
  } catch (error) {
    // Two first saves of one holiday: the second changes the row of the first.
    if (!isUniqueViolation(error)) throw error;
    await prisma.holidayWelcome.update({ where: { key: holiday.key }, data: change });
  }
}

const note = (actorId: string, what: string, key: string, more: Record<string, unknown> = {}) => audit(actorId, `attendance.welcome_${what}`, "HolidayWelcome", key, more);

export async function changeWelcome(actorId: string, key: string, change: { enabled?: boolean; recipe?: unknown }, now = new Date()): Promise<HolidayWelcomeCard> {
  const holiday = await holidayOf(key, now);
  const data: Parameters<typeof save>[2] = {};
  if (change.enabled !== undefined) data.enabled = change.enabled;
  if (change.recipe !== undefined) {
    const checked = checkHolidayRecipe(change.recipe, holiday.title);
    if (!checked.ok) throw new AppError(422, checked.problems.join(" "), { code: "WELCOME_RECIPE", details: { problems: checked.problems } });
    data.liveRecipe = json(checked.recipe);
    data.source = "ADMIN";
  }
  await save(actorId, holiday, data);
  await note(actorId, "updated", key, { fields: Object.keys(data).filter((f) => f !== "source"), ...(change.enabled === undefined ? {} : { enabled: change.enabled }) });
  return cardNow(holiday);
}

export async function putBackBuiltIn(actorId: string, key: string, now = new Date()): Promise<HolidayWelcomeCard> {
  const holiday = await holidayOf(key, now);
  await prisma.holidayWelcome.updateMany({ where: { key }, data: { liveRecipe: Prisma.DbNull, source: "BUILT_IN", updatedById: actorId } });
  await note(actorId, "put_back", key);
  return cardNow(holiday);
}

/* ------------------------------------------------------------------ *
 * Drafts by AI
 * ------------------------------------------------------------------ */

/** The right to make this holiday's draft until the time returned, or null while somebody else has it. */
async function claim(actorId: string, holiday: CalendarHoliday, forMs: number): Promise<Date | null> {
  const now = new Date();
  const aiUntil = new Date(now.getTime() + forMs);
  const { key, title } = holiday;
  const data = { aiUntil, aiProblem: null, updatedById: actorId };
  const taken = await prisma.holidayWelcome.updateMany({ where: { key, OR: [{ aiUntil: null }, { aiUntil: { lte: now } }] }, data });
  if (taken.count === 1) return aiUntil;
  if (await prisma.holidayWelcome.findUnique({ where: { key }, select: { id: true } })) return null;
  try {
    await prisma.holidayWelcome.create({ data: { key, title, ...data } });
    return aiUntil;
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/** Ends a claim. False, and nothing is written, when it ran out and somebody else has it now. */
async function finish(key: string, aiUntil: Date, data: Prisma.HolidayWelcomeUpdateManyMutationInput): Promise<boolean> {
  return (await prisma.holidayWelcome.updateMany({ where: { key, aiUntil }, data: { ...data, aiUntil: null } })).count === 1;
}

/** Ours are said as they are: switched off, over the budget. A provider's own words can hold anything, so they are not. */
function problemOf(error: unknown): AppError {
  if (error instanceof AppError && (isHrProviderStop(error) || [402, 403].includes(error.statusCode))) return error;
  console.warn(`[welcome-moments] AI failed: ${errorCodeOf(error)}`);
  return new AppError(502, NO_ANSWER, { code: "WELCOME_AI_FAILED" });
}

type Outcome = { problem: null } | { problem: AppError; /** The next holiday would fail for the same reason. */ stop: boolean };

const draftChanged = () => new AppError(409, "This design has changed since you opened it. Look at it again.", { code: "WELCOME_DRAFT_CHANGED" });

/** One call, kept as a draft when its answer is a design. The live design and an older draft stay when it is not. Never throws. */
async function makeDraft(actorId: string, holiday: CalendarHoliday, aiUntil: Date, wish?: string): Promise<Outcome> {
  const failed = async (problem: AppError, stop: boolean): Promise<Outcome> => {
    // The claim runs out by itself when even this can't be written.
    await finish(holiday.key, aiUntil, { aiProblem: problem.message.slice(0, 300) }).catch((e: unknown) => console.warn(`[welcome-moments] claim not released: ${errorCodeOf(e)}`));
    return { problem, stop };
  };
  let raw: unknown;
  try {
    raw = await draftHolidayDesign({ name: holiday.title, wish, userId: actorId });
  } catch (error) {
    return failed(problemOf(error), true);
  }
  try {
    const recipe = acceptHolidayDesign(raw, holiday.title);
    if (!recipe) return await failed(new AppError(502, NO_DESIGN, { code: "WELCOME_AI_UNUSABLE" }), false);
    // Too late: nothing was kept, so nothing is noted either.
    if (!(await finish(holiday.key, aiUntil, { draftRecipe: json(recipe), aiProblem: null }))) return { problem: draftChanged(), stop: false };
    await note(actorId, "drafted", holiday.key);
    return { problem: null };
  } catch (error) {
    console.error(`[welcome-moments] draft not kept: ${errorCodeOf(error)}`);
    return failed(new AppError(500, NOT_KEPT, { code: "WELCOME_NOT_SAVED" }), false);
  }
}

export async function draftWelcome(actorId: string, key: string, wish?: string, now = new Date()): Promise<HolidayWelcomeCard> {
  const holiday = await holidayOf(key, now);
  const off = await aiOff();
  if (off) throw new AppError(403, off, { code: "WELCOME_AI_OFF" });
  const aiUntil = await claim(actorId, holiday, ONE_DRAFT_MS);
  if (!aiUntil) throw new AppError(409, "AI is making a design for this holiday already. Wait a moment.", { code: "WELCOME_AI_BUSY" });
  const outcome = await makeDraft(actorId, holiday, aiUntil, wish);
  if (outcome.problem) throw outcome.problem;
  return cardNow(holiday);
}

type Claimed = { holiday: CalendarHoliday; aiUntil: Date };

/** Before each call the claims still open get their time anew, so all of them can be short: after a restart no card says "creating" for long. */
async function extend(claimed: readonly Claimed[]): Promise<Claimed[]> {
  const kept: Claimed[] = [];
  for (const { holiday, aiUntil } of claimed) {
    const next = new Date(Date.now() + ONE_DRAFT_MS);
    const { count } = await prisma.holidayWelcome.updateMany({ where: { key: holiday.key, aiUntil }, data: { aiUntil: next } });
    if (count === 1) kept.push({ holiday, aiUntil: next });
  }
  return kept;
}

/** One after another, so that a batch does not take the provider away from everybody else. What fails for one holiday does not end the batch. */
async function makeDrafts(actorId: string, claimed: readonly Claimed[]): Promise<void> {
  let waiting: readonly Claimed[] = claimed;
  while (waiting.length > 0) {
    try {
      waiting = await extend(waiting);
    } catch (error) {
      // Not extended, they run out by themselves.
      console.error(`[welcome-moments] batch ended: ${errorCodeOf(error)}`);
      return;
    }
    const [first, ...rest] = waiting;
    if (!first) return;
    const outcome = await makeDraft(actorId, first.holiday, first.aiUntil);
    if (outcome.problem && outcome.stop) {
      const aiProblem = outcome.problem.message.slice(0, 300);
      await Promise.allSettled(rest.map((c) => finish(c.holiday.key, c.aiUntil, { aiProblem })));
      return;
    }
    waiting = rest;
  }
}

/** Starts drafts for holidays that only have the general design. */
export async function draftMissingWelcomes(actorId: string, now = new Date()): Promise<{ started: number; left: number }> {
  const off = await aiOff();
  if (off) throw new AppError(403, off, { code: "WELCOME_AI_OFF" });
  const missing = (await cards(now)).filter(({ card }) => card.generic && card.enabled && !card.draft && !card.creating).map((c) => c.holiday);
  const claimed: Claimed[] = [];
  for (const holiday of missing.slice(0, WELCOME_AI_AT_ONCE)) {
    const aiUntil = await claim(actorId, holiday, ONE_DRAFT_MS);
    if (aiUntil) claimed.push({ holiday, aiUntil });
  }
  if (claimed.length > 0) runInBackground(makeDrafts(actorId, claimed), "welcome-moments");
  return { started: claimed.length, left: Math.max(0, missing.length - WELCOME_AI_AT_ONCE) };
}

export async function acceptDraft(actorId: string, key: string, updatedAt: string, now = new Date()): Promise<HolidayWelcomeCard> {
  const holiday = await holidayOf(key, now);
  const row = await prisma.holidayWelcome.findUnique({ where: { key } });
  const recipe = storedRecipe(row?.draftRecipe, holiday.title);
  if (!row || !recipe) throw new AppError(404, "There is no draft for this holiday.", { code: "WELCOME_NO_DRAFT" });
  if (row.updatedAt.toISOString() !== updatedAt) throw draftChanged();
  const done = await prisma.holidayWelcome.updateMany({
    where: { key, updatedAt: row.updatedAt },
    data: { liveRecipe: json(recipe), draftRecipe: Prisma.DbNull, source: "AI", updatedById: actorId }
  });
  if (done.count === 0) throw draftChanged();
  await note(actorId, "draft_used", key);
  return cardNow(holiday);
}

export async function dropDraft(actorId: string, key: string, now = new Date()): Promise<HolidayWelcomeCard> {
  const holiday = await holidayOf(key, now);
  const done = await prisma.holidayWelcome.updateMany({ where: { key }, data: { draftRecipe: Prisma.DbNull, aiProblem: null, updatedById: actorId } });
  if (done.count > 0) await note(actorId, "draft_dropped", key);
  return cardNow(holiday);
}
