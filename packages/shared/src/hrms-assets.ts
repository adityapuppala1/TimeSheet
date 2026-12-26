/**
 * HRMS programme phase 5, Assets: company equipment and who has it. Module `assets` (Team, Enterprise). Served under /api/hr/assets/*.
 * Plan: docs/superpowers/plans/2026-12-25-hrms-joining.md, decisions D22 to D30.
 */
import { z } from "zod";
import type { HrOrgPerson } from "./hrms-organisation.js";
import type { HrNamed } from "./hrms-positions.js";
import { hrPayCurrencies, type HrPayCurrency } from "./hrms-interviews-offers.js";

const id = z.string().min(1).max(191);
const isRealDay = (text: string) => {
  const at = new Date(`${text}T00:00:00.000Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === text;
};
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date.").refine(isRealDay, "Choose a date.");
const required = (message: string, max: number) => z.string().trim().min(1, message).max(max, `Keep this to ${max} characters or fewer.`);
const optional = (max: number) => z.string().trim().max(max, `Keep this to ${max} characters or fewer.`);
const uniqueBy = <T>(items: readonly T[], key: (item: T) => string) => new Set(items.map(key)).size === items.length;
/** The row version the caller saw. Another one is 409 HR_ASSET_CHANGED, nothing is written. */
const seen = z.number().int().min(1);

/* ---------- States ---------- */

/** RESERVED: set aside for a joiner who has no account yet, or for an employee. "Returned" is an event: the asset is in stock again. */
export const hrAssetStatuses = ["IN_STOCK", "RESERVED", "ISSUED", "REPAIR", "LOST", "RETIRED"] as const;
export type HrAssetStatus = (typeof hrAssetStatuses)[number];
export const HR_ASSET_STATUS_LABELS: Record<HrAssetStatus, string> = {
  IN_STOCK: "In stock",
  RESERVED: "Reserved",
  ISSUED: "Issued",
  REPAIR: "In repair",
  LOST: "Lost",
  RETIRED: "Retired"
};
export const hrAssetConditions = ["NEW", "GOOD", "FAIR", "DAMAGED"] as const;
export type HrAssetCondition = (typeof hrAssetConditions)[number];
export const HR_ASSET_CONDITION_LABELS: Record<HrAssetCondition, string> = { NEW: "New", GOOD: "Good", FAIR: "Fair", DAMAGED: "Damaged" };
const condition = z.enum(hrAssetConditions, "Choose the condition.");

export const hrAssetActions = ["reserve", "release", "issue", "return", "repair", "restock", "lose", "retire"] as const;
export type HrAssetAction = (typeof hrAssetActions)[number];
/** From which states each action is possible. Any other is 409 HR_ASSET_STATE. */
export const HR_ASSET_ACTION_FROM: Record<HrAssetAction, readonly HrAssetStatus[]> = {
  reserve: ["IN_STOCK"],
  release: ["RESERVED"],
  issue: ["IN_STOCK", "RESERVED"],
  return: ["ISSUED"],
  repair: ["IN_STOCK", "ISSUED"],
  restock: ["REPAIR", "LOST", "RETIRED"],
  lose: ["IN_STOCK", "ISSUED", "REPAIR"],
  retire: ["IN_STOCK", "REPAIR", "LOST"]
};
/** Possible while the module is off: they only bring equipment back or set the record right. */
export const HR_ASSET_ACTIONS_WHEN_OFF: readonly HrAssetAction[] = ["release", "return", "restock", "lose", "retire"];

/* ---------- Types and settings ---------- */

export const HR_ASSET_PREFIX_DEFAULT = "AST";
export const HR_ASSET_CODE_DIGITS = 5;
/** "AST-00171". Numbers run per prefix, so types may share one or have their own. */
export const formatHrAssetCode = (prefix: string, number: number) => `${prefix}-${String(number).padStart(HR_ASSET_CODE_DIGITS, "0")}`;

export const hrAssetTypeSchema = z.strictObject({
  name: required("Name the type.", 60),
  prefix: z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9]{1,7}$/, "Use 2 to 8 letters or numbers, starting with a letter."),
  /** A new asset of this type must have a serial number. */
  needsSerial: z.boolean()
});
export type HrAssetTypeInput = z.infer<typeof hrAssetTypeSchema>;
export const hrAssetTypeArchiveSchema = z.strictObject({ archived: z.boolean() });
export interface HrAssetTypeView extends HrAssetTypeInput {
  id: string;
  assets: number;
  inStock: number;
  archived: boolean;
}
/** Seeded by the migration. */
export const HR_DEFAULT_ASSET_TYPES: readonly HrAssetTypeInput[] = [
  { name: "Laptop", prefix: HR_ASSET_PREFIX_DEFAULT, needsSerial: true },
  { name: "Monitor", prefix: HR_ASSET_PREFIX_DEFAULT, needsSerial: true },
  { name: "Phone", prefix: HR_ASSET_PREFIX_DEFAULT, needsSerial: true },
  { name: "Headset", prefix: HR_ASSET_PREFIX_DEFAULT, needsSerial: false },
  { name: "Access card", prefix: HR_ASSET_PREFIX_DEFAULT, needsSerial: false }
];

export const HR_ASSET_KEEPERS_MAX = 20;
export const HR_ASSET_CONFIRM_TEXT = "I have received this equipment in the condition shown. I will take care of it and return it when I leave or when I am asked.";
export const hrAssetSettingsInputSchema = z.strictObject({
  version: z.number().int().min(0),
  /** Off (the default): the named keepers have no access. Left out of a save: what is stored stays. */
  keepersEnabled: z.boolean().optional(),
  /** People without an HR role, for example IT, who run the register while keepersEnabled is on: everything but types, settings and purchase cost. */
  keeperIds: z.array(id).max(HR_ASSET_KEEPERS_MAX, "Choose 20 people or fewer.").refine((all) => uniqueBy(all, (k) => k), "Each person can be chosen once."),
  /** What the employee confirms. Copied to each issue. */
  confirmText: required("Write what the employee confirms.", 500),
  /** In the "warranty ending" list and count from this many days before. */
  warrantyDays: z.number().int().min(7, "Enter 7 to 365 days.").max(365, "Enter 7 to 365 days."),
  currency: z.enum(hrPayCurrencies, "Choose a currency."),
  /** What a person gets, by designation. designationId null: everybody without a line of their own. */
  packs: z
    .array(z.strictObject({ designationId: id.nullable(), typeIds: z.array(id).max(15).refine((all) => uniqueBy(all, (t) => t), "Each type can be listed once.") }))
    .max(300)
    .refine((all) => uniqueBy(all, (p) => p.designationId ?? ""), "Each designation can be listed once.")
});
export type HrAssetSettingsInput = z.infer<typeof hrAssetSettingsInputSchema>;
export interface HrAssetSettingsView extends HrAssetSettingsInput {
  keepersEnabled: boolean;
  types: HrAssetTypeView[];
  designations: HrNamed[];
  keepers: HrOrgPerson[];
}
export const HR_DEFAULT_ASSET_SETTINGS: Readonly<HrAssetSettingsInput> = { version: 0, keepersEnabled: false, keeperIds: [], confirmText: HR_ASSET_CONFIRM_TEXT, warrantyDays: 60, currency: "INR", packs: [] };

/* ---------- The register ---------- */

const COST_MESSAGE = "Enter a whole amount, without decimals.";
const assetFields = {
  typeId: z.string().min(1, "Choose a type.").max(191),
  model: required("Enter the make and model.", 120),
  serial: optional(80),
  purchasedOn: day.nullable(),
  /** Left out by someone who may not see it: what is stored stays. */
  cost: z.number(COST_MESSAGE).int(COST_MESSAGE).min(0, COST_MESSAGE).max(1_000_000_000, "This amount is too large.").nullable().optional(),
  warrantyEndsOn: day.nullable(),
  condition,
  siteId: id.nullable(),
  note: optional(500)
};
type AssetDates = { purchasedOn: string | null; warrantyEndsOn: string | null };
const datesInOrder = (a: AssetDates) => a.purchasedOn === null || a.warrantyEndsOn === null || a.warrantyEndsOn >= a.purchasedOn;
const DATES = { path: ["warrantyEndsOn"], message: "The warranty ends before the purchase date." };
/** `code` empty: the next number. A company that has labels already types its own; it must be free (409 HR_ASSET_CODE_TAKEN). */
const code = z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9/_-]{0,39}$/, "Use letters, numbers, - / or _ in the asset number, 40 at most.").or(z.literal(""));
export const hrAssetCreateSchema = z.strictObject({ code, ...assetFields }).refine(datesInOrder, DATES);
export type HrAssetCreateInput = z.infer<typeof hrAssetCreateSchema>;
export const hrAssetUpdateSchema = z.strictObject({ seen, ...assetFields }).refine(datesInOrder, DATES);
export type HrAssetUpdateInput = z.infer<typeof hrAssetUpdateSchema>;

/** Exactly one: an employee, or a joiner who has accepted (reserve only). */
const holder = { userId: id.nullable(), preJoinerId: id.nullable() };
const oneHolder = (h: { userId: string | null; preJoinerId: string | null }) => (h.userId === null) !== (h.preJoinerId === null);
const ONE = { path: ["userId"], message: "Choose one person." };
export const hrAssetReserveSchema = z.strictObject({ seen, ...holder }).refine(oneHolder, ONE);
export type HrAssetReserveInput = z.infer<typeof hrAssetReserveSchema>;
export const hrAssetIssueSchema = z.strictObject({
  seen,
  userId: z.string().min(1, "Choose the person.").max(191),
  /** Today or up to 30 days back. */
  issuedOn: day,
  condition,
  /** A loan. null: until they leave. */
  dueBackOn: day.nullable(),
  /** The person sees it. */
  note: optional(500)
});
export type HrAssetIssueInput = z.infer<typeof hrAssetIssueSchema>;
export const hrAssetReturnSchema = z.strictObject({ seen, returnedOn: day, condition, note: optional(500), /** Straight to repair instead of stock. */ toRepair: z.boolean() });
export type HrAssetReturnInput = z.infer<typeof hrAssetReturnSchema>;
/** release, repair, restock, lose, retire. From ISSUED, repair and lose also end the issue. */
export const hrAssetMoveSchema = z.strictObject({ seen, condition: condition.nullable(), note: optional(500) });
export type HrAssetMoveInput = z.infer<typeof hrAssetMoveSchema>;
/** The body of DELETE /hr/assets/:id. */
export const hrAssetRemoveSchema = z.strictObject({ seen });

/** WAITING: the employee has not answered yet. PROBLEM: they say that something is not right. */
export const hrAssetConfirmStates = ["WAITING", "CONFIRMED", "PROBLEM"] as const;
export type HrAssetConfirmState = (typeof hrAssetConfirmStates)[number];
export const HR_ASSET_CONFIRM_LABELS: Record<HrAssetConfirmState, string> = { WAITING: "Waiting for confirmation", CONFIRMED: "Confirmed", PROBLEM: "Reported a problem" };
export const hrAssetConfirmSchema = z
  .strictObject({ ok: z.boolean(), note: optional(500) })
  .refine((c) => c.ok || c.note !== "", { path: ["note"], message: "Say what is not right." });
export type HrAssetConfirmInput = z.infer<typeof hrAssetConfirmSchema>;

export interface HrAssetHolder {
  /** null for a joiner who has no account yet. */
  person: HrOrgPerson | null;
  preJoinerId: string | null;
  name: string;
  /** "Engineering", "Joins 11 January", "Left 21 December". Never a last working day that has not passed. */
  detail: string;
}
export interface HrAssetIssueView {
  id: string;
  holder: HrAssetHolder;
  issuedOn: string;
  issuedBy: HrOrgPerson | null;
  conditionOut: HrAssetCondition;
  note: string;
  dueBackOn: string | null;
  confirm: { state: HrAssetConfirmState; at: string | null; note: string };
  returnedOn: string | null;
  receivedBy: HrOrgPerson | null;
  conditionIn: HrAssetCondition | null;
  /** How it ended, when not by a normal return. */
  ended: "RETURNED" | "REPAIR" | "LOST" | null;
}
export interface HrAssetRow {
  id: string;
  code: string;
  type: HrNamed;
  model: string;
  condition: HrAssetCondition;
  status: HrAssetStatus;
  holder: HrAssetHolder | null;
  site: HrNamed | null;
  warrantyEndsOn: string | null;
  warranty: "NONE" | "OK" | "ENDING" | "ENDED";
  /** Issued to someone who has left, or a loan past its day. */
  overdue: "LEFT" | "LOAN" | null;
  /** What this reader may do with it now. */
  can: Record<HrAssetAction, boolean> & { remind: boolean };
}
export const hrAssetEventKinds = ["ADDED", "IMPORTED", "EDITED", "RESERVED", "RELEASED", "ISSUED", "CONFIRMED", "PROBLEM", "RETURNED", "REPAIR", "RESTOCKED", "LOST", "RETIRED", "REMINDED"] as const;
export type HrAssetEventKind = (typeof hrAssetEventKinds)[number];
export interface HrAssetView extends HrAssetRow {
  seen: number;
  serial: string;
  purchasedOn: string | null;
  /** null: not known, or the reader may not see it (keepers). */
  cost: number | null;
  currency: HrPayCurrency;
  note: string;
  issue: HrAssetIssueView | null;
  /** Newest first. */
  earlier: HrAssetIssueView[];
  /** Newest first. `by` null: the system. */
  history: Array<{ kind: HrAssetEventKind; at: string; by: HrOrgPerson | null; note: string }>;
  can: Record<HrAssetAction, boolean> & { edit: boolean; remind: boolean; /** Only while it was never reserved or issued. */ remove: boolean; seeCost: boolean };
}

/** WARRANTY: ending or ended, not retired or lost. LEAVERS: `overdue` LEFT. CONFIRM: waiting, or a problem was reported. */
export const hrAssetListViews = ["ALL", "ISSUED", "IN_STOCK", "RESERVED", "REPAIR", "LOST", "RETIRED", "WARRANTY", "LEAVERS", "LOANS", "CONFIRM"] as const;
export type HrAssetListView = (typeof hrAssetListViews)[number];
export const HR_ASSET_PAGE_SIZE = 50;
export interface HrAssetNumbers {
  issued: number;
  /** Different people. */
  issuedTo: number;
  inStock: number;
  /** The type with the most in stock. */
  topInStock: { type: string; count: number } | null;
  repair: number;
  repairOver14Days: number;
  notReturned: number;
  warrantyEnding: number;
  confirmWaiting: number;
}
export interface HrAssetList {
  items: HrAssetRow[];
  total: number;
  page: number;
  numbers: HrAssetNumbers;
  types: HrNamed[];
  /** The sites to filter by. A keeper needs no HR route for them. */
  sites: HrNamed[];
  /** `seeCost`: the reader may see and enter the purchase cost. Keepers may not. */
  can: { add: boolean; import: boolean; configure: boolean; seeCost: boolean };
}

/* ---------- One person's assets ---------- */

/** The card on a person's page, an exit and a joiner; in "My team" without serial numbers. */
export interface HrPersonAssets {
  holding: Array<HrAssetRow & { issue: HrAssetIssueView | null }>;
  /** What their designation gets, and whether they have one (reserved counts). Empty without a pack. */
  pack: Array<{ type: HrNamed; has: boolean; inStock: number }>;
  /** For someone with an accepted exit: everything in `holding` must come back by then. */
  returnBy: string | null;
  can: { issue: boolean; return: boolean };
}
export interface HrMyAssets {
  items: Array<{ issueId: string; code: string; type: string; model: string; serial: string; issuedOn: string; condition: HrAssetCondition; dueBackOn: string | null; note: string; confirmText: string; confirm: HrAssetIssueView["confirm"] }>;
  returned: Array<{ issueId: string; code: string; type: string; model: string; returnedOn: string; condition: HrAssetCondition | null }>;
  returnBy: string | null;
}

/* ---------- Import ---------- */

export const HR_ASSET_IMPORT_MAX = 500;
/** One CSV row, split by the browser. Values are checked one row at a time by the server. */
export const hrAssetImportSchema = z.strictObject({
  dryRun: z.boolean(),
  rows: z
    .array(
      z.strictObject({
        code: z.string().max(100),
        type: z.string().max(100),
        model: z.string().max(200),
        serial: z.string().max(200),
        condition: z.string().max(40),
        purchasedOn: z.string().max(40),
        cost: z.string().max(40),
        warrantyEndsOn: z.string().max(40),
        site: z.string().max(200),
        /** Work email or employee code. Filled in: the asset is issued to them, and they are asked to confirm. */
        holder: z.string().max(300)
      })
    )
    .min(1, "The file has no rows.")
    .max(HR_ASSET_IMPORT_MAX, `Import up to ${HR_ASSET_IMPORT_MAX} assets at a time.`)
});
export type HrAssetImportInput = z.infer<typeof hrAssetImportSchema>;
export interface HrAssetImportResult {
  /** With dryRun: how many would be. */
  added: number;
  issued: number;
  /** `row` is 1 for the first asset. With any error nothing is added. */
  errors: Array<{ row: number; message: string }>;
}
