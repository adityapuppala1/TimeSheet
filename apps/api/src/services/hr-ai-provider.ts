/**
 * "HR data uses" (AI tab): the one provider that may receive HR data (docs/superpowers/plans/2026-12-26-hrms-access-and-gaps.md
 * part F item 3). Not set, HR data goes where everything else goes.
 *
 * THE RULE, for a call that carries HR data once it is set: that provider or nobody. Removed, switched off, failing or busy, the call
 * stops with a message that says so. ai.service.ts#callChat applies it, the one door of every AI text call.
 *
 * WHICH CALLS CARRY HR DATA: those of an HR feature, by name; and an Ask AI or agent step once an HR tool's answer is in its prompt.
 * What a person types into Ask AI before any tool ran cannot be told apart from another question, so it is not covered. After one ran,
 * the whole conversation is, and document search in it matches words only: the search text would go to the embeddings provider.
 */
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { audit } from "./audit.service.js";
import { TOOL_MODULES } from "./module-access-tools.js";

const SETTINGS_ID = "global";
const HR_AI_PROVIDER = "HR_AI_PROVIDER";

/** Every other HR feature's name starts with "hr_". */
const NAMED_HR_FEATURES: ReadonlySet<string> = new Set(["attendance_insights", "attendance_weekly_summary", "celebration_messages", "holiday_welcome_design", "company_policy_draft", "face_review_summary", "face_policy_copilot"]);
/** Text from Buddy Chat goes to the provider chosen for HR data as well: people write about themselves and each other there. */
export const isBuddyAiFeature = (feature: string): boolean => feature.startsWith("buddy_");
export const isHrDataFeature = (feature: string): boolean => feature.startsWith("hr_") || isBuddyAiFeature(feature) || NAMED_HR_FEATURES.has(feature);

const HR_TOOL_AREAS: ReadonlySet<string> = new Set(["leave", "attendance", "organisation"]);
/**
 * Tools outside those modules whose answer can hold HR text, figures or facts about people: a notice says "Your leave was approved",
 * the workload board's hours are what leave has left of them, and the lists of people give managers, job titles and who has left.
 */
const NAMED_HR_TOOLS: ReadonlySet<string> = new Set(["my_notifications", "face_verification_stats", "audit_log", "workload", "find_people", "user_stats", "get_team_summary"]);
export const isHrDataTool = (tool: string): boolean => NAMED_HR_TOOLS.has(tool) || (TOOL_MODULES[tool] ?? []).some((key) => HR_TOOL_AREAS.has(key.split(".")[0]));

/** `toolCalls` as an Ask AI answer stores them. */
export const usedHrTool = (toolCalls: unknown): boolean =>
  Array.isArray(toolCalls) && toolCalls.some((call: { tool?: unknown } | null) => typeof call?.tool === "string" && isHrDataTool(call.tool));

const EXCHANGES_AT_ONCE = 500;
/** Whether an HR tool answered anywhere in this person's Ask AI conversation, however long ago: it ends when they clear their history. */
export async function hrDataInConversation(userId: string): Promise<boolean> {
  for (let skip = 0; ; skip += EXCHANGES_AT_ONCE) {
    const rows = await prisma.aiAskExchange.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip, take: EXCHANGES_AT_ONCE, select: { toolCalls: true } });
    if (rows.some((row) => usedHrTool(row.toolCalls))) return true;
    if (rows.length < EXCHANGES_AT_ONCE) return false;
  }
}

/** A saved example (evals) whose inputs or answer hold HR data: an HR feature's own, or an agent step that had read an HR tool. */
export function isHrDataExample(feature: string, params: unknown): boolean {
  if (isHrDataFeature(feature)) return true;
  const transcript = (params as { transcript?: unknown } | null)?.transcript;
  return usedHrTool(transcript);
}

const stop = (message: string) => new AppError(409, message, { code: HR_AI_PROVIDER });
const unusable = () => stop("AI for HR data is stopped: the provider chosen for it is not available. A super admin can choose another in Workspace settings, AI, under \"HR data uses\". Nothing was sent.");
export const hrProviderFailed = () => stop("The AI provider chosen for HR data is not answering, and HR data is not sent to another one. Try again later, or ask a super admin.");
/** The two refusals above: said to staff as they are. Everything else a provider says stays in the log. */
export const isHrProviderStop = (error: unknown): boolean => error instanceof AppError && error.code === HR_AI_PROVIDER;

/** The chosen provider, or null when none is chosen. Throws when it cannot be used: never another one instead. */
export async function hrDataProvider(settings: { hrDataProviderId?: string | null }) {
  if (!settings.hrDataProviderId) return null;
  const row = await prisma.aIProviderConfig.findUnique({ where: { id: settings.hrDataProviderId } });
  if (!row?.enabled) throw unusable();
  return row;
}

/**
 * HR data has a provider of its own. Ask AI then leaves job titles and managers out of what it says to the usual one: the asker's own
 * line, the page they are on, and find_entity. find_people still has them, and moves the conversation to the HR provider.
 */
export async function hrDataHasOwnProvider(): Promise<boolean> {
  const settings = await prisma.globalAISettings.findUnique({ where: { id: SETTINGS_ID }, select: { hrDataProviderId: true } });
  return Boolean(settings?.hrDataProviderId);
}

const bodySchema = z.strictObject({ providerId: z.string().min(1).max(191).nullable() });

/** The super admin's choice. `providerId` null: the same as the rest. */
export async function saveHrDataProvider(actor: { id: string; ip?: string }, body: unknown): Promise<{ hrDataProviderId: string | null }> {
  const { providerId } = bodySchema.parse(body);
  if (providerId !== null) {
    const row = await prisma.aIProviderConfig.findUnique({ where: { id: providerId }, select: { enabled: true } });
    if (!row) throw new AppError(404, "This provider was not found. Reload the page and choose again.", { code: "AI_PROVIDER_NOT_FOUND" });
    if (!row.enabled) throw new AppError(409, "This provider is switched off. Switch it on first, then choose it for HR data.", { code: "AI_PROVIDER_OFF" });
  }
  const before = await prisma.globalAISettings.findUnique({ where: { id: SETTINGS_ID }, select: { hrDataProviderId: true } });
  const data = { hrDataProviderId: providerId, updatedById: actor.id };
  await prisma.globalAISettings.upsert({ where: { id: SETTINGS_ID }, update: data, create: { id: SETTINGS_ID, ...data }, select: { id: true } });
  await audit(actor.id, "settings.ai_hr_provider_updated", "GlobalAISettings", SETTINGS_ID, { from: before?.hrDataProviderId ?? null, to: providerId }, { ipAddress: actor.ip });
  return { hrDataProviderId: providerId };
}

/** Before a provider is removed: HR AI would stop at once, so the choice is changed first. */
export async function assertNotHrDataProvider(providerId: string): Promise<void> {
  const settings = await prisma.globalAISettings.findUnique({ where: { id: SETTINGS_ID }, select: { hrDataProviderId: true } });
  if (settings?.hrDataProviderId !== providerId) return;
  throw new AppError(409, "HR data uses this provider. Choose another one under \"HR data uses\" first, then remove it.", { code: "AI_PROVIDER_IN_USE" });
}
