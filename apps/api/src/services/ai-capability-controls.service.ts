/**
 * The AI tab's "Capabilities & autonomy" section: every capability with its on/off switch and its last 30 days of use, whichever
 * module the switch belongs to.
 *
 * WHY THE SWITCHES STAY WHERE THEY ARE: each feature already asks its own store (GlobalAISettings, HrmsSettings.aiFeatures,
 * GlobalAttendanceSettings, BuddyChatSettings) before it calls a model. One screen needs one way to change them, not one table: moving them would
 * change what is on during an upgrade. So this file reads and writes those stores through the code that already guards them.
 *
 * TURNING ON AND TURNING OFF ARE NOT SYMMETRICAL: on is refused with the owning module's own refusal (plan, module off); off is
 * never refused, so a workspace whose plan lapsed can still stop a feature. `lockedReason` is that same refusal, asked in advance,
 * so the screen cannot promise what the save refuses.
 *
 * Its own file, not ai-autonomy.service.ts: the agent runtime imports that one, and has no business reaching HR or attendance settings.
 */
import { z } from "zod";
import type { HrAiFeature } from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { AppError } from "../middleware/error.js";
import { errorCodeOf } from "../utils/error-code.js";
import { isHrLockContention } from "../utils/lock-contention.js";
import { describeAutonomyCatalogue, type AutonomyCatalogueEntry } from "./ai-autonomy.service.js";
import { AI_CAPABILITIES, findCapability, type AiCapabilityArea, type AiCapabilitySpec } from "./ai-capability.registry.js";
import { getGlobalAISettings } from "./ai.service.js";
import { assertAttendanceEntitled, getAttendanceSettings, type AttendanceSettingsInput } from "./attendance-settings.service.js";
import { audit } from "./audit.service.js";
import { buddyAiRefusal, readBuddyStored, setBuddyAiSwitch } from "./buddy/settings.js";
import { getHrAiSwitches, setHrAiFeature } from "./hr-organisation/ai-features.js";
import { getHrmsStatus, hrmsModuleRefusal } from "./hrms-settings.service.js";
import { saveAttendanceSettings, validateAttendanceSettings } from "./settings-save.service.js";

const USAGE_DAYS = 30;
const DAY_MS = 86_400_000;

export interface AiCapabilityOption {
  key: string;
  label: string;
  hint: string;
  enabled: boolean;
}

export interface AiCapabilityUsage {
  /** The capability these calls are logged under, when it is another one: they cannot be told apart, so a total counts them once. */
  sharedWith: string | null;
  /** Every attempt, the failed ones included. */
  calls30d: number;
  failures30d: number;
  costUsd30d: number;
  /** The last attempt ever, not only in the last 30 days: null means never used. */
  lastUsedAt: string | null;
}

export interface AiCapabilityEntry extends AutonomyCatalogueEntry {
  area: AiCapabilityArea;
  reads: string | null;
  /** Where the switch is stored. null: no switch of its own. */
  control: { source: "ai" | "hrms" | "attendance" | "buddy"; key: string } | null;
  /** What is stored. A stored `true` can still do nothing while AI itself, the plan or the module is off. */
  enabled: boolean;
  /** Why it cannot be switched ON now. Switching off always works. */
  lockedReason: string | null;
  options: AiCapabilityOption[];
  /** Null: it never calls a model, so there is nothing to count. */
  usage: AiCapabilityUsage | null;
}

export interface AiCapabilityCatalogue {
  autonomyEnabled: boolean;
  capabilities: AiCapabilityEntry[];
}

/** Who may see attendance insights: three switches of their own under one capability. */
const INSIGHT_OPTIONS = [
  { key: "self", column: "aiInsightsSelf", label: "Employees", hint: "Each person sees suggestions about their own attendance." },
  { key: "manager", column: "aiInsightsManager", label: "Managers", hint: "Managers see suggestions about their team." },
  { key: "org", column: "aiInsightsOrg", label: "Organisation", hint: "Admins see suggestions about the whole workspace." }
] as const;

type AttendanceKey = (typeof INSIGHT_OPTIONS)[number]["column"] | "aiAttendanceSummaryEnabled";

/** The attendance columns a switch writes: one audience, or all three when none is named. */
function attendanceKeys(spec: AiCapabilitySpec, option?: string): AttendanceKey[] {
  if (spec.moduleSwitch?.source !== "attendance") return [];
  if (spec.moduleSwitch.key !== "aiInsights") return [spec.moduleSwitch.key];
  return INSIGHT_OPTIONS.filter((o) => option === undefined || o.key === option).map((o) => o.column);
}

const attendancePatch = (keys: readonly AttendanceKey[], enabled: boolean): AttendanceSettingsInput => Object.fromEntries(keys.map((key) => [key, enabled]));

/* ------------------------------------------------------------------ *
 * Reading
 * ------------------------------------------------------------------ */

function controlOf(spec: AiCapabilitySpec): AiCapabilityEntry["control"] {
  if (spec.featureToggle) return { source: "ai", key: spec.featureToggle };
  return spec.moduleSwitch ? { source: spec.moduleSwitch.source, key: spec.moduleSwitch.key } : null;
}

/** The refusal switching on would meet, or null. An error that is no refusal (the plan could not be read) locks too, as the save fails closed. */
async function refusalOf(check: () => Promise<unknown>): Promise<string | null> {
  try {
    await check();
    return null;
  } catch (error) {
    if (error instanceof AppError && error.statusCode < 500) return error.message;
    console.warn(`[ai-capabilities] a switch could not be checked: ${errorCodeOf(error)}`);
    return "The plan could not be checked. Reload the page to try again.";
  }
}

/** Only the insights need the plan's AI item (validateAttendanceSettings). The weekly summary does not: without AI a template writes it. */
async function checkAttendance(keys: readonly AttendanceKey[]): Promise<void> {
  await assertAttendanceEntitled();
  if (!(await getAttendanceSettings()).attendanceEnabled) {
    throw new AppError(403, "Attendance is switched off for this workspace.", { code: "ATTENDANCE_OFF" });
  }
  await validateAttendanceSettings(attendancePatch(keys, true));
}

interface SwitchState {
  ai: Awaited<ReturnType<typeof getGlobalAISettings>>;
  hrms: Awaited<ReturnType<typeof getHrAiSwitches>>;
  attendance: Awaited<ReturnType<typeof getAttendanceSettings>>;
  buddy: Awaited<ReturnType<typeof readBuddyStored>>["settings"];
  /** `hrms`: by switch. */
  locks: { hrms: Partial<Record<HrAiFeature, string | null>>; aiInsights: string | null; aiAttendanceSummaryEnabled: string | null; buddy: string | null };
}

async function hrLocks(): Promise<SwitchState["locks"]["hrms"]> {
  // Read once for all of them; a failed read is every switch's refusal.
  const status = getHrmsStatus();
  const switches = AI_CAPABILITIES.flatMap((c) => (c.moduleSwitch?.source === "hrms" ? [c.moduleSwitch] : []));
  const entries = switches.map(async ({ key, modules }) => {
    const lock = await refusalOf(async () => {
      const known = await status;
      const refusal = modules.map((m) => hrmsModuleRefusal(known, m)).find((r) => r !== null);
      if (refusal) throw refusal;
    });
    return [key, lock] as const;
  });
  return Object.fromEntries(await Promise.all(entries));
}

async function loadSwitchState(): Promise<SwitchState> {
  const [ai, hrms, attendance, buddy, hrmsLock, insightsLock, summaryLock, buddyLock] = await Promise.all([
    getGlobalAISettings(),
    getHrAiSwitches(),
    getAttendanceSettings(),
    readBuddyStored(),
    hrLocks(),
    refusalOf(() => checkAttendance(INSIGHT_OPTIONS.map((o) => o.column))),
    refusalOf(() => checkAttendance(["aiAttendanceSummaryEnabled"])),
    refusalOf(async () => {
      const refusal = await buddyAiRefusal();
      if (refusal) throw refusal;
    })
  ]);
  return { ai, hrms, attendance, buddy: buddy.settings, locks: { hrms: hrmsLock, aiInsights: insightsLock, aiAttendanceSummaryEnabled: summaryLock, buddy: buddyLock } };
}

/** The greetings belong to the Celebrations page: with that page off, they can be switched off but not on. */
const CELEBRATIONS_OFF = "Birthdays and work anniversaries are switched off in the People (HR) settings.";
const isCelebrations = (spec: AiCapabilitySpec) => spec.id === "celebration_messages";

function switchOf(spec: AiCapabilitySpec, state: SwitchState): Pick<AiCapabilityEntry, "enabled" | "lockedReason" | "options"> {
  if (spec.featureToggle) {
    const lockedReason = isCelebrations(spec) && !state.attendance.celebrationsEnabled ? CELEBRATIONS_OFF : null;
    return { enabled: Boolean(state.ai[spec.featureToggle]), lockedReason, options: [] };
  }
  if (spec.moduleSwitch?.source === "hrms") return { enabled: state.hrms[spec.moduleSwitch.key], lockedReason: state.locks.hrms[spec.moduleSwitch.key] ?? null, options: [] };
  if (spec.moduleSwitch?.source === "buddy") return { enabled: state.buddy[spec.moduleSwitch.key], lockedReason: state.locks.buddy, options: [] };
  if (spec.moduleSwitch?.source === "attendance") {
    const lockedReason = state.locks[spec.moduleSwitch.key];
    const enabled = attendanceKeys(spec).some((key) => Boolean(state.attendance[key]));
    const options = spec.moduleSwitch.key === "aiInsights" ? INSIGHT_OPTIONS.map(({ key, column, label, hint }) => ({ key, label, hint, enabled: Boolean(state.attendance[column]) })) : [];
    return { enabled, lockedReason, options };
  }
  return { enabled: true, lockedReason: null, options: [] };
}

const UNUSED: AiCapabilityUsage = { sharedWith: null, calls30d: 0, failures30d: 0, costUsd30d: 0, lastUsedAt: null };

/** By AIUsageLog.feature. Two grouped queries: the 30-day figures, and the last use ever, which the
 *  (feature, createdAt) index answers without reading the rows. */
async function loadUsage(): Promise<Map<string, AiCapabilityUsage>> {
  const [recent, last] = await Promise.all([
    prisma.aIUsageLog.groupBy({
      by: ["feature", "success"],
      where: { createdAt: { gte: new Date(Date.now() - USAGE_DAYS * DAY_MS) } },
      _count: { _all: true },
      _sum: { costUsdEstimate: true }
    }),
    prisma.aIUsageLog.groupBy({ by: ["feature"], _max: { createdAt: true } })
  ]);
  const usage = new Map(last.map((row) => [row.feature, { ...UNUSED, lastUsedAt: row._max.createdAt?.toISOString() ?? null }]));
  for (const row of recent) {
    const entry = usage.get(row.feature) ?? { ...UNUSED };
    entry.calls30d += row._count._all;
    if (!row.success) entry.failures30d += row._count._all;
    entry.costUsd30d = Number((entry.costUsd30d + Number(row._sum.costUsdEstimate ?? 0)).toFixed(4));
    usage.set(row.feature, entry);
  }
  return usage;
}

function usageOf(spec: AiCapabilitySpec, usage: Map<string, AiCapabilityUsage>): AiCapabilityUsage | null {
  if (spec.usageFeature === null) return null;
  const feature = spec.usageFeature ?? spec.id;
  return { ...(usage.get(feature) ?? UNUSED), sharedWith: feature === spec.id ? null : (findCapability(feature)?.title ?? null) };
}

/** The autonomy catalogue with each capability's area, switch and usage. */
export async function describeCapabilityCatalogue(): Promise<AiCapabilityCatalogue> {
  const [state, usage] = await Promise.all([loadSwitchState(), loadUsage()]);
  const { autonomyEnabled, capabilities } = await describeAutonomyCatalogue(state.ai);
  return {
    autonomyEnabled,
    capabilities: capabilities.map((entry): AiCapabilityEntry => {
      const spec = findCapability(entry.capability)!;
      return { ...entry, area: spec.area, reads: spec.reads, control: controlOf(spec), ...switchOf(spec, state), usage: usageOf(spec, usage) };
    })
  };
}

/* ------------------------------------------------------------------ *
 * Switching
 * ------------------------------------------------------------------ */

export const capabilitySwitchBody = z.strictObject({ enabled: z.boolean(), option: z.string().min(1).max(40).optional() });
export type CapabilitySwitchInput = z.infer<typeof capabilitySwitchBody>;

function assertOption(spec: AiCapabilitySpec, option: string | undefined): void {
  if (option === undefined) return;
  const known = spec.moduleSwitch?.key === "aiInsights" && INSIGHT_OPTIONS.some((o) => o.key === option);
  if (!known) throw new AppError(422, "This capability has no such option.", { code: "AI_CAPABILITY_OPTION" });
}

async function writeSwitch(actor: { id: string; ip?: string }, spec: AiCapabilitySpec, input: CapabilitySwitchInput): Promise<void> {
  if (spec.featureToggle) {
    if (input.enabled && isCelebrations(spec) && !(await getAttendanceSettings()).celebrationsEnabled) throw new AppError(403, CELEBRATIONS_OFF, { code: "CELEBRATIONS_OFF" });
    const data = { [spec.featureToggle]: input.enabled, updatedById: actor.id };
    await prisma.globalAISettings.upsert({ where: { id: "global" }, update: data, create: { id: "global", ...data } });
    // The same row PATCH /settings/ai writes for this switch.
    await audit(actor.id, "settings.ai_updated", "GlobalAISettings", "global", { [spec.featureToggle]: input.enabled }, { ipAddress: actor.ip });
    return;
  }
  if (spec.moduleSwitch?.source === "hrms") return setHrAiFeature(actor, spec.moduleSwitch.key, input.enabled, spec.moduleSwitch.modules);
  if (spec.moduleSwitch?.source === "buddy") return setBuddyAiSwitch(actor, spec.moduleSwitch.key, input.enabled);
  if (spec.moduleSwitch?.source === "attendance") {
    const keys = attendanceKeys(spec, input.option);
    // Only switching on asks the plan and the module.
    if (input.enabled) await checkAttendance(keys);
    await saveAttendanceSettings(actor.id, attendancePatch(keys, input.enabled), actor.ip);
    return;
  }
  throw new AppError(409, `"${spec.title}" has no switch of its own.`, { code: "AI_CAPABILITY_NO_SWITCH" });
}

/** A lock lost to another save (P2028, P2034, MySQL 1205 or 1213): nothing was written. */
function lostTheLock(error: unknown): never {
  if (isHrLockContention(error)) throw new AppError(409, "Someone else is saving these settings now, so nothing was changed. Wait a moment, then switch it again.", { code: "HR_REQUEST_BUSY" });
  throw error;
}

/** Without `option`, attendance insights are switched for all three audiences at once. */
export async function switchCapability(actor: { id: string; ip?: string }, capability: string, input: CapabilitySwitchInput): Promise<AiCapabilityEntry> {
  const spec = findCapability(capability);
  if (!spec) throw new AppError(404, "This AI capability was not found.", { code: "AI_CAPABILITY_NOT_FOUND" });
  assertOption(spec, input.option);
  await writeSwitch(actor, spec, input).catch(lostTheLock);
  return (await describeCapabilityCatalogue()).capabilities.find((entry) => entry.capability === spec.id)!;
}
