/** One plan's unsaved edits under "Entitlements by tier" (PlanTiers.tsx), and what a save sends of them. */
import { PLAN_REPLACED_COLUMNS, type BackupFrequency } from "@timesheet/shared";
import { PLAN_CAPABILITIES, PLAN_QUOTAS, type ChatPlatform, type PlanCapabilityKey, type PlanQuotaKey, type PlanTierLimitRow, type SsoProvider } from "../../services/platform-admin-api";

/** What the module table does not hold. The rest is neither shown nor sent here, so this save can't undo a choice made there. */
export const OTHER_CAPABILITIES = PLAN_CAPABILITIES.filter((c) => !PLAN_REPLACED_COLUMNS.includes(c.key));

/** Numbers are held as strings because they are held by `<input type="number">`; an empty box has
 *  to survive being empty while it is being retyped, and `Number("")` is 0. */
export type TierDraft = {
  seatLimit: string;
  budget: string;
  /** The list price in MAJOR units as typed ("8", "8.50"), converted to minor units on save. An
   *  EMPTY string is meaningful and is not zero: it means "this tier has no list price", which is
   *  what Enterprise is. `payloadFromDraft` sends `null` for it, and the API accepts null. */
  listPrice: string;
  providers: SsoProvider[];
  chatPlatforms: ChatPlatform[];
  capabilities: Partial<Record<PlanCapabilityKey, boolean>>;
  quotas: Record<PlanQuotaKey, string>;
  backupFrequency: BackupFrequency;
  maxBackupDestinations: string;
  backupPitrEnabled: boolean;
};

export const draftFromRow = (row: PlanTierLimitRow): TierDraft => ({
  seatLimit: row.seatLimit.toString(),
  budget: row.aiMonthlyBudgetCeilingUsd,
  // Null becomes "", not "0". The difference is the whole point: an unset price is excluded from
  // MRR, and a zero price is a free tier that is counted.
  listPrice: row.listPricePerSeatMinor === null || row.listPricePerSeatMinor === undefined ? "" : (row.listPricePerSeatMinor / 100).toString(),
  providers: row.allowedSsoProviders,
  chatPlatforms: row.allowedChatPlatforms,
  capabilities: Object.fromEntries(OTHER_CAPABILITIES.map((c) => [c.key, row[c.key]])),
  quotas: Object.fromEntries(PLAN_QUOTAS.map((q) => [q.key, String(row[q.key] ?? 0)])) as Record<PlanQuotaKey, string>,
  backupFrequency: row.backupFrequency ?? "NONE",
  maxBackupDestinations: String(row.maxBackupDestinations ?? 0),
  backupPitrEnabled: row.backupPitrEnabled ?? false
});

const payloadFromDraft = (draft: TierDraft) => ({
  seatLimit: Number(draft.seatLimit),
  aiMonthlyBudgetCeilingUsd: Number(draft.budget),
  // `Math.round` because a price typed as "8.005" must not reach the database as 800.5 minor
  // units. An empty box sends null, which CLEARS the price rather than setting it to nothing owed.
  listPricePerSeatMinor: draft.listPrice.trim() === "" ? null : Math.round(Number(draft.listPrice) * 100),
  allowedSsoProviders: draft.providers,
  allowedChatPlatforms: draft.chatPlatforms,
  ...draft.capabilities,
  ...(Object.fromEntries(PLAN_QUOTAS.map((q) => [q.key, Number(draft.quotas[q.key]) || 0])) as Record<PlanQuotaKey, number>),
  backupFrequency: draft.backupFrequency,
  maxBackupDestinations: Number(draft.maxBackupDestinations) || 0,
  backupPitrEnabled: draft.backupPitrEnabled
});

/** The fields whose value differs from what was loaded. */
export function changedFields(from: TierDraft, to: TierDraft): Partial<ReturnType<typeof payloadFromDraft>> {
  const before = payloadFromDraft(from) as Record<string, unknown>;
  return Object.fromEntries(Object.entries(payloadFromDraft(to)).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])));
}
