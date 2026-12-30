/**
 * What a plan includes, module by module. The rules behind "Modules by plan" in the platform console and the exceptions of one
 * workspace. Pure, no I/O: the console draws with them and the server checks and saves with them.
 *
 * TWO PLACES HOLD THE CHOICE, and a change writes the right one:
 *  - the plan's own on/off columns (PlanTierLimit.*Enabled) stay the source for whole modules and for the parts that have a column;
 *  - `subModuleDenies` names the parts and modules that have none.
 * A workspace has the same two on top: `featureOverrides` for the columns, `subModuleOverrides` for the rest.
 *
 * A COLUMN OFTEN CARRIES MORE THAN ONE PART. So switching one part on never brings its neighbours along: they are named as left
 * out in the same change. A column that serves several modules goes off only when every one of them is off.
 */
import { ACCESS_CATALOGUE, type AccessEntry, type AccessLink } from "./access-catalogue.js";
import { ACCESS_LEAVES, accessChildren, accessEntry, accessTitle, deniedByPlan, dependents, normalisePlanDenies, type AccessCell } from "./access-rules.js";
import { BUDDY_NEVER_REASON, BUDDY_NEVER_TIERS, BUDDY_PLAN_COLUMNS, BUDDY_PLAN_LATER } from "./buddy-chat.js";
import type { PlanTier } from "./index.js";

export interface PlanChoice {
  /** Column -> included. One that is absent counts as included. */
  capabilities: Readonly<Record<string, boolean>>;
  /** What is left out although the columns allow it. */
  denies: readonly string[];
}

/** What a fresh install leaves out of each plan on top of its columns: nothing. The seed, the pricing texts and their test
 *  read it, so a part that is taken out here disappears from the price list as well. */
export const PLAN_TIER_SUB_MODULE_DENIES: Record<PlanTier, readonly string[]> = { STARTER: [], TEAM: [], ENTERPRISE: [] };

/** The module or part a column switches, when it switches exactly one. */
export const PLAN_COLUMN_OWNER: Readonly<Record<string, string>> = {
  approvalsEnabled: "tickets.signoffs",
  proofingEnabled: "tickets.proofing",
  resourceMgmtEnabled: "planning.workload",
  goalsEnabled: "planning.goals",
  changeManagementEnabled: "changes",
  attendanceEnabled: "attendance",
  attendanceIntegrationsEnabled: "attendance.integrations",
  leaveManagementEnabled: "leave",
  hrmsPositionsEnabled: "organisation.positions",
  hrmsDocumentsEnabled: "documents",
  hrmsOnboardingEnabled: "onboarding",
  hrmsOffboardingEnabled: "exits",
  hrmsHiringEnabled: "hiring",
  hrmsPerformanceEnabled: "performance",
  hrmsPayEnabled: "pay",
  hrmsPayrollEnabled: "payroll.months",
  hrmsExpensesEnabled: "expenses",
  hrmsAssetsEnabled: "assets",
  hrmsAnnouncementsEnabled: "announcements",
  hrmsSurveysEnabled: "surveys",
  hrmsTrainingEnabled: "training",
  hrmsBenefitsEnabled: "benefits",
  hrmsLearningEnabled: "learning",
  hrmsConnectorsEnabled: "connectors",
  hrmsSalaryEnabled: "salary",
  hrmsHelpdeskEnabled: "helpdesk",
  buddyChatEnabled: "buddy",
  buddyGroupsEnabled: "buddy.groups",
  buddyFilesEnabled: "buddy.files",
  buddyAiEnabled: "buddy.ai",
  buddyInvestigationsEnabled: "buddy.investigations",
  buddyPrivateEnabled: "buddy.private"
};
/** Serve several modules, all of them in the catalogue: off once the last of them is off. */
export const PLAN_SHARED_COLUMNS: readonly string[] = ["ganttEnabled", "aiPmCopilotEnabled", "hrmsCoreEnabled"];
/** Also stand for things the catalogue does not list, so they keep their own switch under "Entitlements by tier". Switching a
 *  part on here can switch them on, never off. */
export const PLAN_WIDER_COLUMNS: readonly string[] = ["hrPoliciesEnabled", "hrmsPerformanceAdvancedEnabled"];
/** Every column this screen reads. */
export const PLAN_ACCESS_COLUMNS: readonly string[] = [...Object.keys(PLAN_COLUMN_OWNER), ...PLAN_SHARED_COLUMNS, ...PLAN_WIDER_COLUMNS];
/** The columns whose old switch is replaced by the module table. */
export const PLAN_REPLACED_COLUMNS: readonly string[] = [...Object.keys(PLAN_COLUMN_OWNER), ...PLAN_SHARED_COLUMNS];

const OWN_COLUMN = new Map(Object.entries(PLAN_COLUMN_OWNER).map(([column, key]) => [key, column]));

/* ---------- Which rows can be switched ---------- */

const outsidePlans = (entry: AccessEntry) => entry.alwaysOn !== null || entry.area === "admin";
/** A module's own settings page goes with the module: without it nobody could set up what the plan includes. */
const isSettingsPart = (entry: AccessEntry) => entry.key.endsWith(".setup") || entry.key === "hr_settings";

/** Why a plan can't leave this out, or null when it can. */
export function planLockReason(key: string): string | null {
  const entry = accessEntry(key);
  if (!entry) return "Not a module.";
  if (entry.alwaysOn) return entry.alwaysOn;
  if (entry.area === "admin") return "Administration is part of every plan, so nobody loses their workspace.";
  return isSettingsPart(entry) ? "The settings go with the module." : null;
}

/* ---------- What a tier can never have ---------- */

/** Is this column out of reach for the tier, whatever a plan or an exception says? */
const SALARY_COLUMN = "hrmsSalaryEnabled";
export const SALARY_NEVER_REASON = "Salary and tax is for the Team and Enterprise plans.";
export const neverInTier = (tier: PlanTier, column: string): boolean => (BUDDY_NEVER_TIERS.includes(tier) && BUDDY_PLAN_COLUMNS.includes(column)) || (tier === "STARTER" && column === SALARY_COLUMN);
export const neverReason = (column: string): string => (column === SALARY_COLUMN ? SALARY_NEVER_REASON : BUDDY_NEVER_REASON);

/** Why a row can't be switched on for this tier, or null. Said on top of planLockReason, which holds for every tier. A part that is not released yet is
 *  locked in every tier; what the plan holds for it counts once it is. */
export function tierLockReason(tier: PlanTier, key: string): string | null {
  const never = accessEntry(key)?.plan.find((column) => neverInTier(tier, column));
  if (never !== undefined) return neverReason(never);
  const later = BUDDY_PLAN_LATER.find((part) => `buddy.${part.key}` === key);
  return later ? `${later.title} are not available yet.` : null;
}

/** The choice as the tier may have it. Applied last, over plan and exceptions, by the server and by the screens. */
export function limitToTier(tier: PlanTier, choice: PlanChoice): PlanChoice {
  const never = Object.keys(choice.capabilities).filter((column) => choice.capabilities[column] && neverInTier(tier, column));
  return never.length === 0 ? choice : { ...choice, capabilities: { ...choice.capabilities, ...Object.fromEntries(never.map((column) => [column, false])) } };
}

/** What a change would switch on that the tier can never have. What was stored before (from a higher tier) is not counted, so an
 *  old exception never blocks another save. */
export const beyondTier = (tier: PlanTier, before: Readonly<Record<string, boolean>>, after: Readonly<Record<string, boolean>>): string[] =>
  Object.keys(after).filter((column) => after[column] && !before[column] && neverInTier(tier, column));

/** The parts that hold routes and that a plan can leave out. */
const PLAN_LEAVES = ACCESS_LEAVES.filter((e) => !outsidePlans(e));
const SWITCHABLE = PLAN_LEAVES.filter((e) => !isSettingsPart(e));
/** The catalogue never changes while the app runs, so what follows from a key is worked out once. */
function once<T>(work: (entry: AccessEntry) => T): (entry: AccessEntry) => T {
  const known = new Map<string, T>();
  return (entry) => {
    if (!known.has(entry.key)) known.set(entry.key, work(entry));
    return known.get(entry.key)!;
  };
}
const partsOnce = once((entry): readonly AccessEntry[] => {
  const children = accessChildren(entry.key);
  return (children.length > 0 ? children : [entry]).filter((e) => planLockReason(e.key) === null);
});
const switchablePartsOf = (key: string): readonly AccessEntry[] => partsOnce(accessEntry(key)!);
const familyOf = (entry: AccessEntry) => entry.parent ?? entry.key;

/** The module another module's column belongs to: the attendance register is part of Payroll and works on Leave. */
const foreignOwners = once((entry): string[] => {
  const owners = entry.plan.map((column) => PLAN_COLUMN_OWNER[column]).filter((owner): owner is string => owner !== undefined);
  return owners.filter((owner) => familyOf(accessEntry(owner)!) !== familyOf(entry));
});

/* ---------- Reading a choice ---------- */

const included = (choice: PlanChoice, column: string) => choice.capabilities[column] !== false;
const columnsAllow = (choice: PlanChoice, entry: AccessEntry) => entry.plan.every((column) => included(choice, column));
/** The columns that are the part's own business. Another module's column is something it needs, not a choice about the part. */
const homeColumns = once((entry): string[] => {
  const foreign = foreignOwners(entry);
  return entry.plan.filter((column) => !foreign.includes(PLAN_COLUMN_OWNER[column]));
});
const isDenied = (choice: PlanChoice, entry: AccessEntry) => choice.denies.includes(entry.key) || choice.denies.includes(entry.parent ?? "");
/** Chosen for the plan, whether or not what it needs is there. */
const isChosen = (choice: PlanChoice, entry: AccessEntry) => homeColumns(entry).every((column) => included(choice, column)) && !isDenied(choice, entry);

const cell = (state: AccessCell["state"], reason: string | null = null, because: string | null = null): AccessCell => ({ state, reason, because });
const LEFT_OUT = "Left out of the plan.";

/** Quotas that can empty a part the plan includes. */
const QUOTA_OF: Readonly<Record<string, string>> = {
  "tickets.requests": "maxRequestForms",
  "planning.portfolio": "maxPortfolios",
  "planning.blueprints": "maxBlueprints",
  "planning.goals": "maxGoals",
  "hiring.jobs": "maxOpenJobs",
  "documents.files": "hrDocumentStorageMb",
  "buddy.groups": "buddyMaxGroupSize",
  "buddy.files": "buddyStorageMb",
  dashboards: "maxDashboards"
};
const quotaOf = (entry: AccessEntry): string | undefined => QUOTA_OF[entry.key] ?? (entry.switches.includes("ai") ? "aiMonthlyBudgetCeilingUsd" : undefined);

function missingOwner(choice: PlanChoice, entry: AccessEntry): string | null {
  return foreignOwners(entry).find((owner) => !included(choice, OWN_COLUMN.get(owner)!)) ?? null;
}

function leafCell(entry: AccessEntry, choice: PlanChoice, denied: ReadonlyMap<string, string | null>, limits: Readonly<Record<string, number>>): AccessCell {
  if (outsidePlans(entry)) return columnsAllow(choice, entry) ? cell("always_on", planLockReason(entry.key)) : cell("off", "Set under Feature limits.");
  const because = denied.get(entry.key) ?? missingOwner(choice, entry);
  if (because) return cell("off", `Needs ${accessTitle(because)}, which is off.`, because);
  if (denied.has(entry.key) || !columnsAllow(choice, entry)) return cell("off", LEFT_OUT);
  const quota = quotaOf(entry);
  return quota !== undefined && limits[quota] === 0 ? cell("on", "Included, but the plan's limit for it is 0.") : cell("on");
}

function moduleCell(cells: readonly AccessCell[]): AccessCell {
  const on = cells.filter((c) => c.state !== "off").length;
  if (on === cells.length) return cells.find((c) => c.state === "always_on") ?? cell("on");
  if (on === 0) return cells.find((c) => c.because !== null) ?? cell("off", LEFT_OUT);
  return cell("partly", `${on} of ${cells.length} parts are included.`);
}

/** The state of every module and part under one plan. `limits`: the plan's numbers, to say when a limit of 0 empties a part. */
export function planCells(choice: PlanChoice, limits: Readonly<Record<string, number>> = {}): Record<string, AccessCell> {
  const denied = deniedByPlan(choice.denies);
  const out: Record<string, AccessCell> = {};
  for (const leaf of ACCESS_LEAVES) out[leaf.key] = leafCell(leaf, choice, denied, limits);
  for (const entry of ACCESS_CATALOGUE) {
    const children = accessChildren(entry.key);
    if (children.length === 0) continue;
    const counted = children.filter((c) => planLockReason(c.key) === null);
    out[entry.key] = moduleCell((counted.length > 0 ? counted : children).map((c) => out[c.key]));
  }
  return out;
}

/** The parts a plan really includes. */
export function planIncludes(choice: PlanChoice): Set<string> {
  const cells = planCells(choice);
  return new Set(PLAN_LEAVES.filter((e) => cells[e.key].state === "on").map((e) => e.key));
}

/* ---------- Changing a choice ---------- */

export interface PlanChange {
  key: string;
  on: boolean;
}

interface Draft {
  capabilities: Record<string, boolean>;
  denies: Set<string>;
}

/** A denied module written out as its parts, so that one of them can be switched on alone. Its settings page is back at once. */
function openModule(draft: Draft, entry: AccessEntry): void {
  if (entry.parent && draft.denies.delete(entry.parent)) for (const part of switchablePartsOf(entry.parent)) draft.denies.add(part.key);
  draft.denies.delete(entry.key);
}

/** The other way round: every part left out by name = the module is left out. */
function closeModule(draft: Draft, parent: string | null): void {
  if (!parent || !switchablePartsOf(parent).every((e) => draft.denies.has(e.key))) return;
  for (const child of accessChildren(parent)) draft.denies.delete(child.key);
  draft.denies.add(parent);
}

function leaveOut(draft: Draft, key: string): void {
  const entry = accessEntry(key)!;
  const column = OWN_COLUMN.get(key);
  for (const child of accessChildren(key)) draft.denies.delete(child.key);
  if (column) {
    draft.capabilities[column] = false;
    draft.denies.delete(key);
  } else if (!draft.denies.has(entry.parent ?? "")) {
    draft.denies.add(key);
    closeModule(draft, entry.parent);
  }
}

function include(draft: Draft, key: string): void {
  draft.denies.delete(key);
  for (const child of accessChildren(key)) draft.denies.delete(child.key);
  for (const entry of switchablePartsOf(key)) {
    openModule(draft, entry);
    for (const column of homeColumns(entry)) draft.capabilities[column] = true;
  }
}

/** Everything a change switches on: the row itself and what it can't work without. A whole module does not bring another
 *  module along for one of its parts; asking for that part itself does. */
function wantedBy(key: string): string[] {
  const found = new Set([key]);
  for (const wanted of found) {
    const owners = accessChildren(wanted).length > 0 ? [] : foreignOwners(accessEntry(wanted)!);
    for (const need of [...switchablePartsOf(wanted).flatMap((e) => e.needs), ...owners]) found.add(need);
  }
  return [...found];
}

/** A column that no part uses any more goes off, so the rest of the app reads the same answer. */
function tidyColumns(draft: Draft): void {
  const choice = { capabilities: draft.capabilities, denies: [...draft.denies] };
  for (const column of PLAN_SHARED_COLUMNS) {
    const users = SWITCHABLE.filter((e) => e.plan.includes(column));
    if (included(choice, column) && !users.some((e) => isChosen(choice, e))) draft.capabilities[column] = false;
  }
}

const inOrder = (denies: Iterable<string>) => normalisePlanDenies([...denies]).keys;

/** One switch changed. What it needs comes on with it, and nothing else does. Rows that can't be switched are left alone. */
export function applyPlanChange(choice: PlanChoice, change: PlanChange): PlanChoice {
  if (planLockReason(change.key) !== null) return choice;
  const draft: Draft = { capabilities: { ...choice.capabilities }, denies: new Set(choice.denies) };
  if (!change.on) {
    leaveOut(draft, change.key);
    tidyColumns(draft);
    return { capabilities: draft.capabilities, denies: inOrder(draft.denies) };
  }
  const before = new Set(SWITCHABLE.filter((e) => isChosen(choice, e)).map((e) => e.key));
  const wanted = wantedBy(change.key);
  for (const key of wanted) include(draft, key);
  const asked = new Set(wanted.flatMap((key) => switchablePartsOf(key).map((e) => e.key)));
  const now: PlanChoice = { capabilities: { ...draft.capabilities }, denies: [...draft.denies] };
  for (const entry of SWITCHABLE) if (!before.has(entry.key) && !asked.has(entry.key) && isChosen(now, entry)) leaveOut(draft, entry.key);
  return { capabilities: draft.capabilities, denies: inOrder(draft.denies) };
}

/** What else a change brings along, for the screen: the rows it switches on besides the one that was asked for. */
export function planChangeBrings(choice: PlanChoice, change: PlanChange): string[] {
  if (!change.on) return [];
  const before = planIncludes(choice);
  const family = new Set([change.key, ...accessChildren(change.key).map((c) => c.key)]);
  return [...planIncludes(applyPlanChange(choice, change))].filter((key) => !before.has(key) && !family.has(key));
}

/* ---------- What a change means ---------- */

export interface PlanDifference {
  /** `because` = the needed part that is off, null when it was chosen. */
  stops: { key: string; because: string | null }[];
  starts: string[];
  /** Stays, with something missing. */
  loses: AccessLink[];
  /** Columns that also carry something the module table has no row for, when they change. PLAN_UNLISTED names it. */
  unlisted: { stops: string[]; starts: string[] };
}

/** What stands behind a wider column besides its modules, in words. */
export const PLAN_UNLISTED: Readonly<Record<string, string>> = {
  hrPoliciesEnabled: "HR policies: leave rules by policy, leave paid out when somebody leaves, and drafting a policy from a file",
  hrmsPerformanceAdvancedEnabled: "Performance, advanced: feedback from colleagues and calibration"
};
/** The name of a module, a part or a column of a plan. */
export function planItemTitle(key: string): string {
  if (accessEntry(key)) return accessTitle(key);
  return PLAN_UNLISTED[key] ?? (PLAN_COLUMN_OWNER[key] ? accessTitle(PLAN_COLUMN_OWNER[key]) : key);
}

export function planDifference(before: PlanChoice, after: PlanChoice): PlanDifference {
  const was = planIncludes(before);
  const now = planIncludes(after);
  const cells = planCells(after);
  const stops = [...was].filter((key) => !now.has(key)).map((key) => ({ key, because: cells[key].because }));
  const unlisted = {
    stops: PLAN_WIDER_COLUMNS.filter((column) => included(before, column) && !included(after, column)),
    starts: PLAN_WIDER_COLUMNS.filter((column) => !included(before, column) && included(after, column))
  };
  const links = stops.flatMap((s) => dependents(s.key).worksWithIt).filter((link) => now.has(link.key));
  return { stops, starts: [...now].filter((key) => !was.has(key)), loses: [...new Map(links.map((l) => [`${l.key}:${l.loses}`, l])).values()], unlisted };
}

/** What `after` has beyond the tier and `before` had not: parts, settings pages, and columns that no such part speaks for. */
export function planBeyond(tier: PlanChoice, before: PlanChoice, after: PlanChoice): string[] {
  const inPlan = planIncludes(tier);
  const had = planIncludes(before);
  const parts = [...planIncludes(after)].filter((key) => !inPlan.has(key) && !had.has(key));
  const spokenFor = (column: string) => !PLAN_WIDER_COLUMNS.includes(column) && homeUsers.get(column)!.some((e) => parts.includes(e.key));
  const columns = PLAN_ACCESS_COLUMNS.filter((column) => included(after, column) && !included(tier, column) && !included(before, column) && !spokenFor(column));
  return [...parts, ...columns];
}

/* ---------- One workspace's exceptions ---------- */

/**
 * `parts` holds what the operator ANSWERED, at the row it was answered for (a module or a part): true = on whatever the plan
 * says, false = off. A part's own answer goes before its module's. Nothing that merely follows from an answer is kept there.
 *
 * `capabilities` holds columns. Those that follow from the answers are written along with them, because the rest of the app
 * reads the columns. The others are older choices made column by column; they stay as they are until their row is changed.
 *
 * Opening one part opens its column, and the column may carry neighbours. They are closed when the choice is READ, and only
 * while the plan leaves them out itself: once the workspace moves to a plan that has them, they are there.
 */
export interface PlanExceptions {
  /** Columns this workspace has its own answer for (Organization.featureOverrides, only the ones of this screen). */
  capabilities: Readonly<Record<string, boolean>>;
  /** The operator's answers (Organization.subModuleOverrides). */
  parts: Readonly<Record<string, boolean>>;
}
export const NO_EXCEPTIONS: PlanExceptions = { capabilities: {}, parts: {} };

type Answers = Readonly<Record<string, boolean>>;
const answerFor = (answers: Answers, entry: AccessEntry): boolean | undefined => answers[entry.key] ?? answers[entry.parent ?? ""];

/** The parts the answers keep open: the answered ones and what they can't work without. An "off" goes before being needed. */
function openedBy(answers: Answers): Set<string> {
  const open = new Set<string>();
  const wanted = new Set(Object.keys(answers).filter((key) => answers[key]));
  for (const key of wanted) {
    const parts = switchablePartsOf(key).filter((e) => answerFor(answers, e) !== false);
    parts.forEach((e) => open.add(e.key));
    const owners = accessChildren(key).length > 0 ? [] : parts.flatMap(foreignOwners);
    for (const need of [...parts.flatMap((e) => e.needs), ...owners]) wanted.add(need);
  }
  return open;
}

const homeUsers = new Map(PLAN_ACCESS_COLUMNS.map((column) => [column, SWITCHABLE.filter((e) => homeColumns(e).includes(column))]));

/** The columns that follow from the answers. A column goes off when every part on it was answered "off". */
function columnsOf(answers: Answers): Record<string, boolean> {
  const open = openedBy(answers);
  const columns: Record<string, boolean> = {};
  for (const [column, users] of homeUsers) {
    if (users.some((e) => open.has(e.key))) columns[column] = true;
    else if (!PLAN_WIDER_COLUMNS.includes(column) && users.every((e) => answerFor(answers, e) === false)) columns[column] = false;
  }
  return columns;
}

/** The stored columns that no answer explains: older choices. */
function olderColumns(exceptions: PlanExceptions): Record<string, boolean> {
  const derived = columnsOf(exceptions.parts);
  return Object.fromEntries(Object.entries(exceptions.capabilities).filter(([column, value]) => derived[column] !== value));
}

/** The columns the module table answers for in this workspace: all but the wider ones, and a wider one while an answer needs it. */
export function columnsHeldByModules(parts: Answers): string[] {
  const derived = columnsOf(parts);
  return [...PLAN_REPLACED_COLUMNS, ...PLAN_WIDER_COLUMNS.filter((column) => derived[column] !== undefined)];
}

/** What is stored for these exceptions: the answers with the columns that follow from them, and the older columns. */
export const storedExceptions = ({ capabilities, parts }: PlanExceptions): PlanExceptions => ({ capabilities: { ...capabilities, ...columnsOf(parts) }, parts: { ...parts } });

/** The plan of one workspace: its tier with the exceptions on top. The same rule the server enforces. */
export function withExceptions(tier: PlanChoice, { capabilities, parts }: PlanExceptions): PlanChoice {
  const open = openedBy(parts);
  const derived = columnsOf(parts);
  /** The plan without the columns that only follow from an answer: what every neighbour had before. */
  const without: PlanChoice = { capabilities: { ...tier.capabilities, ...olderColumns({ capabilities, parts }) }, denies: tier.denies };
  const closed = (entry: AccessEntry): boolean => {
    if (open.has(entry.key)) return false;
    const answer = answerFor(parts, entry);
    if (answer !== undefined) return !answer;
    if (isDenied(tier, entry)) return true;
    // Only a neighbour's answer opened its column: neither the plan nor an older column did.
    return !isChosen(without, entry) && homeColumns(entry).some((column) => derived[column]);
  };
  const denies = new Set(SWITCHABLE.filter(closed).map((e) => e.key));
  for (const { key } of ACCESS_CATALOGUE) {
    const partsOf = accessChildren(key).length > 0 ? switchablePartsOf(key) : [];
    if (partsOf.length > 0 && partsOf.every((e) => denies.has(e.key))) denies.add(key);
  }
  return { capabilities: { ...tier.capabilities, ...capabilities }, denies: inOrder(denies) };
}

export type PlanExceptionValue = "tier" | "on" | "off";

/** Takes back the answer of a row and of its parts. The other parts of an answered module keep that answer as their own. */
function takeBack(answers: Record<string, boolean>, key: string): void {
  const parent = accessEntry(key)!.parent;
  if (parent && answers[parent] !== undefined) {
    for (const part of switchablePartsOf(parent)) answers[part.key] ??= answers[parent];
    delete answers[parent];
  }
  delete answers[key];
  for (const child of accessChildren(key)) delete answers[child.key];
}

/** Works only with another module, which the answer of its own module doesn't open: its own "on" says more than the module's. */
const needsForeign = (key: string): boolean => accessChildren(key).length === 0 && foreignOwners(accessEntry(key)!).length > 0;

function giveAnswer(answers: Record<string, boolean>, key: string, on: boolean): void {
  delete answers[key];
  for (const child of accessChildren(key)) if (!(on && answers[child.key] && needsForeign(child.key))) delete answers[child.key];
  if (answers[accessEntry(key)!.parent ?? ""] !== on || (on && needsForeign(key))) answers[key] = on;
  if (!on) return;
  // What it can't work without must not stay answered "off".
  const isOff = (k: string) => switchablePartsOf(k).some((e) => answerFor(answers, e) === false);
  for (const need of wantedBy(key)) if (need !== key && isOff(need)) takeBack(answers, need);
}

/** An older column gives way to answers: each part it decided for says so itself, but for the row that is being changed. */
function spellOut(answers: Record<string, boolean>, [column, on]: readonly [string, boolean], current: PlanChoice, row: ReadonlySet<string>): void {
  const users = homeUsers.get(column)!.filter((e) => !row.has(e.key) && answerFor(answers, e) === undefined);
  // Open by its column but still shut by another one: nothing was decided for it, so nothing is written.
  const decided = on ? users.filter((e) => isChosen(current, e)) : users;
  for (const { key, parent } of decided) {
    const family = parent ? switchablePartsOf(parent) : [];
    const together = family.length > 0 && family.every((e) => decided.includes(e));
    answers[together ? parent! : key] = on;
  }
}

/** One row of the workspace changed: its own answer, or back to what the tier says. No other row changes with it. */
export function applyExceptionChange(tier: PlanChoice, exceptions: PlanExceptions, key: string, value: PlanExceptionValue): PlanExceptions {
  if (planLockReason(key) !== null) return exceptions;
  const current = withExceptions(tier, exceptions);
  const row = new Set(switchablePartsOf(key).map((e) => e.key));
  const rowColumns = new Set(value === "tier" ? switchablePartsOf(key).flatMap(homeColumns) : []);
  const older = olderColumns(exceptions);
  const answers = { ...exceptions.parts };
  if (value === "tier") takeBack(answers, key);
  else giveAnswer(answers, key, value === "on");
  const givesWay = () => Object.keys(older).find((column) => rowColumns.has(column) || columnsOf(answers)[column] !== undefined);
  for (let column = givesWay(); column; column = givesWay()) {
    const on = older[column];
    delete older[column];
    spellOut(answers, [column, on], current, row);
  }
  return storedExceptions({ capabilities: older, parts: answers });
}

/** What a row of the workspace is set to: "mixed" when the parts of a module differ. */
export function exceptionOf(tier: PlanChoice, exceptions: PlanExceptions, key: string): PlanExceptionValue | "mixed" {
  const current = withExceptions(tier, exceptions);
  const older = olderColumns(exceptions);
  const valueOf = (entry: AccessEntry): PlanExceptionValue => {
    const answer = answerFor(exceptions.parts, entry);
    if (answer !== undefined) return answer ? "on" : "off";
    const columns = homeColumns(entry).filter((column) => older[column] !== undefined);
    if (columns.some((column) => !older[column])) return "off";
    return columns.length > 0 && isChosen(current, entry) ? "on" : "tier";
  };
  const values = new Set(switchablePartsOf(key).map(valueOf));
  return values.size > 1 ? "mixed" : ([...values][0] ?? "tier");
}

/** Open although the tier leaves it out and nobody answered for it: the answered rows that can't work without it. */
export function exceptionNeededBy(tier: PlanChoice, exceptions: PlanExceptions, key: string): string[] {
  const kept = switchablePartsOf(key).filter((e) => answerFor(exceptions.parts, e) === undefined && !isChosen(tier, e));
  return Object.keys(exceptions.parts).filter((k) => {
    if (!exceptions.parts[k]) return false;
    const open = openedBy({ ...Object.fromEntries(Object.entries(exceptions.parts).filter(([, on]) => !on)), [k]: true });
    return kept.some((e) => open.has(e.key));
  });
}

/* ---------- Reading what was stored or sent ---------- */

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A tier's list as it was sent. A settings page can't be named on its own. */
export function normaliseTierDenies(raw: unknown): { denies: string[]; problems: string[] } {
  const { keys, problems } = normalisePlanDenies(raw);
  const locked = keys.filter((key) => planLockReason(key) !== null);
  return { denies: keys.filter((key) => !locked.includes(key)), problems: [...problems, ...locked.map((key) => `${accessTitle(key)}: ${planLockReason(key)}`)] };
}

/** Any value as a map of parts to yes or no. Unknown keys and what no plan can leave out are dropped and named. */
export function normalisePlanParts(raw: unknown): { parts: Record<string, boolean>; problems: string[] } {
  if (raw === null || raw === undefined) return { parts: {}, problems: [] };
  if (!isRecord(raw)) return { parts: {}, problems: ["The exceptions can't be read."] };
  const { keys, problems } = normalisePlanDenies(Object.keys(raw));
  const unreadable = keys.filter((key) => typeof raw[key] !== "boolean");
  return {
    parts: Object.fromEntries(keys.filter((key) => !unreadable.includes(key)).map((key) => [key, raw[key] as boolean])),
    problems: [...problems, ...unreadable.map((key) => `${accessTitle(key)} must be on or off.`)]
  };
}

/** The same for the columns of this screen. */
export function normalisePlanColumns(raw: unknown): { capabilities: Record<string, boolean>; problems: string[] } {
  if (!isRecord(raw)) return { capabilities: {}, problems: ["The plan choices can't be read."] };
  const problems = Object.keys(raw)
    .filter((key) => !PLAN_ACCESS_COLUMNS.includes(key) || typeof raw[key] !== "boolean")
    .map((key) => `"${key.slice(0, 60)}" can't be set here.`);
  return { capabilities: Object.fromEntries(PLAN_ACCESS_COLUMNS.filter((key) => typeof raw[key] === "boolean").map((key) => [key, raw[key] as boolean])), problems };
}

/** The columns of this screen out of a whole plan row. */
export const planColumnsOf = (row: Readonly<Record<string, unknown>>): Record<string, boolean> => Object.fromEntries(PLAN_ACCESS_COLUMNS.map((key) => [key, Boolean(row[key])]));

/* ---------- What the console gets (/api/platform-admin/plan-access and /organizations/:id/plan-access) ---------- */

export interface PlanTierAccess extends PlanChoice {
  tier: PlanTier;
  /** Send it back with a save. Another value on the server means somebody saved in between. */
  version: string;
  capabilities: Record<string, boolean>;
  denies: string[];
  limits: Record<string, number>;
  /** Live workspaces that are entitled to this tier now, trials included. */
  workspaces: number;
}
export interface PlanAccessView {
  tiers: PlanTierAccess[];
}
export interface PlanAccessPreview extends PlanDifference {
  version: string;
  /** `affected`: something stops or starts for it. The others have an exception that already says so. */
  workspaces: { total: number; affected: number };
}
export interface OrgPlanAccessView {
  organizationId: string;
  version: string;
  /** The tier it is entitled to now, trial included. */
  tier: PlanTier;
  onTrial: boolean;
  tierChoice: { capabilities: Record<string, boolean>; denies: string[] };
  exceptions: { capabilities: Record<string, boolean>; parts: Record<string, boolean> };
  limits: Record<string, number>;
}
export interface OrgPlanAccessPreview extends PlanDifference {
  version: string;
  /** What the workspace would have although its tier leaves it out: parts, settings pages and columns (planItemTitle names
   *  them). A save asks for a yes. */
  beyondPlan: string[];
}
