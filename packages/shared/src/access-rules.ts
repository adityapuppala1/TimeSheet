/**
 * The rules that read ./access-catalogue.ts. Pure, no I/O: the server's guard, the settings screen and the platform
 * console all call these, so what the screen shows is what the server does.
 *
 * HOW ACCESS IS DECIDED (all must say yes): plan > workspace switch > role choice (here) > permission key > own scope.
 * A role choice only takes away. It never gives a role something it does not already hold.
 */
import { ACCESS_CATALOGUE, ACCESS_OPEN_PAGES, ACCESS_OPEN_ROUTES, ACCESS_OUTSIDE_EMAILS, type AccessEntry, type AccessLink, type AccessSwitch } from "./access-catalogue.js";
import type { RoleName } from "./index.js";

/** Module or sub-module key -> the roles that must not reach it. `{}` and null both mean "standard". */
export type RoleModuleDenies = Record<string, RoleName[]>;

export type AccessStateKey = "on" | "off" | "partly" | "not_in_plan" | "module_off" | "not_available" | "always_on";

export interface AccessCell {
  state: AccessStateKey;
  /** One plain sentence. null when it is simply on. */
  reason: string | null;
  /** When it is off because something it needs is off: that key. */
  because: string | null;
}

export interface AccessPlan {
  /** PlanTierLimit capability -> included. A capability that is absent counts as included. */
  capabilities?: Readonly<Record<string, boolean>>;
  /** Modules and sub-modules the plan leaves out, workspace exceptions already applied. */
  denied?: readonly string[];
}
export type AccessSwitches = Partial<Record<AccessSwitch, boolean>>;

/** The role order of the screen, highest first. Kept here as a list because index.ts can only be imported as a type. */
export const ACCESS_ROLES: readonly RoleName[] = ["SUPER_ADMIN", "ADMIN", "HR_ADMIN", "HR", "MANAGER", "TEAM_LEAD", "RECRUITER", "EMPLOYEE"];
export const ACCESS_ROLE_LABELS: Record<RoleName, string> = {
  SUPER_ADMIN: "Super admin",
  ADMIN: "Admin",
  HR_ADMIN: "HR Admin",
  HR: "HR",
  MANAGER: "Manager",
  TEAM_LEAD: "Team lead",
  RECRUITER: "Recruiter",
  EMPLOYEE: "Employee"
};

const BY_KEY = new Map(ACCESS_CATALOGUE.map((e) => [e.key, e]));
const CHILDREN = new Map<string, AccessEntry[]>();
for (const entry of ACCESS_CATALOGUE) {
  if (entry.parent) CHILDREN.set(entry.parent, [...(CHILDREN.get(entry.parent) ?? []), entry]);
}

export const accessEntry = (key: string): AccessEntry | undefined => BY_KEY.get(key);
export const accessChildren = (key: string): readonly AccessEntry[] => CHILDREN.get(key) ?? [];
/** The entries that hold routes and pages: sub-modules, and modules without any. */
export const ACCESS_LEAVES: readonly AccessEntry[] = ACCESS_CATALOGUE.filter((e) => !CHILDREN.has(e.key));
/** "Leave: Work from home", for messages and the audit log. */
export function accessTitle(key: string): string {
  const entry = BY_KEY.get(key);
  if (!entry) return key;
  const parent = entry.parent ? BY_KEY.get(entry.parent) : undefined;
  return parent ? `${parent.title}: ${entry.title}` : entry.title;
}

const deniable = (entry: AccessEntry) => entry.alwaysOn === null;
/** An entry a plan can leave out. Settings stay, or nobody could switch anything back. */
const plannable = (entry: AccessEntry) => deniable(entry) && entry.area !== "admin";

/* ---------- What is off ---------- */

/** key -> the needed key that is off, or null when it was switched off itself (or with its module). */
export type DeniedKeys = ReadonlyMap<string, string | null>;
const NOTHING: DeniedKeys = new Map();

function spreadToChildren(denied: Map<string, string | null>, canDeny: (e: AccessEntry) => boolean): void {
  for (const [key, because] of [...denied]) {
    for (const child of accessChildren(key)) if (canDeny(child) && !denied.has(child.key)) denied.set(child.key, because);
  }
}

/** A module whose every sub-module is off is off itself: what needs the module can't work. */
function closeEmptyModules(denied: Map<string, string | null>, counts: (e: AccessEntry) => boolean): void {
  for (const [key, children] of CHILDREN) {
    const relevant = children.filter(counts);
    if (!denied.has(key) && relevant.length > 0 && relevant.every((c) => denied.has(c.key))) denied.set(key, null);
  }
}

/** Everything that is off once `keys` are switched off: their sub-modules, and what can't work without them. */
function closure(keys: Iterable<string>, canDeny: (e: AccessEntry) => boolean, counts: (e: AccessEntry) => boolean): DeniedKeys {
  const denied = new Map<string, string | null>();
  for (const key of keys) {
    const entry = BY_KEY.get(key);
    if (entry && canDeny(entry)) denied.set(key, null);
  }
  let before = -1;
  while (before !== denied.size) {
    before = denied.size;
    spreadToChildren(denied, canDeny);
    closeEmptyModules(denied, counts);
    for (const entry of ACCESS_CATALOGUE) {
      const missing = entry.needs.find((need) => denied.has(need));
      if (missing && canDeny(entry) && !denied.has(entry.key)) denied.set(entry.key, missing);
    }
  }
  return denied;
}

/** What a role has lost. Always empty for SUPER_ADMIN, whatever is stored. */
export function deniedForRole(role: string, denies: RoleModuleDenies | null | undefined): DeniedKeys {
  if (role === "SUPER_ADMIN" || !denies) return NOTHING;
  const own = Object.keys(denies).filter((key) => (denies[key] as readonly string[]).includes(role));
  if (own.length === 0) return NOTHING;
  return closure(own, deniable, (e) => (e.roles as readonly string[]).includes(role));
}

/** What a plan leaves out, for everybody. */
export function deniedByPlan(keys: readonly string[] | null | undefined): DeniedKeys {
  return keys?.length ? closure(keys, plannable, plannable) : NOTHING;
}

/* ---------- State of every row ---------- */

export interface ResolveAccessInput {
  role: RoleName;
  denies?: RoleModuleDenies | null;
  plan?: AccessPlan;
  switches?: AccessSwitches;
}

const cell = (state: AccessStateKey, reason: string | null = null, because: string | null = null): AccessCell => ({ state, reason, because });

interface Context {
  role: RoleName;
  byRole: DeniedKeys;
  byPlan: DeniedKeys;
  plan: AccessPlan;
  switches: AccessSwitches;
}

function leafCell(entry: AccessEntry, ctx: Context): AccessCell {
  if (!entry.roles.includes(ctx.role)) return cell("not_available", entry.notForReason);
  if (ctx.byPlan.has(entry.key) || entry.plan.some((c) => ctx.plan.capabilities?.[c] === false)) return cell("not_in_plan", "Not in your plan.");
  if (entry.switches.some((s) => ctx.switches[s] === false)) return cell("module_off", "Switched off for the whole workspace.");
  if (entry.alwaysOn) return cell("always_on", entry.alwaysOn);
  if (ctx.role === "SUPER_ADMIN") return cell("always_on", "Super admins always have everything, so nobody can lock the workspace.");
  if (!ctx.byRole.has(entry.key)) return cell("on", entry.byName && !entry.byName.roles.includes(ctx.role) ? entry.byName.note : null);
  const because = ctx.byRole.get(entry.key) ?? null;
  return because ? cell("off", `Needs ${accessTitle(because)}, which is off.`, because) : cell("off", "Switched off for this role.");
}

function moduleCell(entry: AccessEntry, cells: readonly AccessCell[]): AccessCell {
  const on = cells.filter((c) => c.state === "on" || c.state === "always_on");
  const off = cells.filter((c) => c.state === "off");
  if (on.length > 0 && off.length > 0) return cell("partly", `${on.length} of ${on.length + off.length} parts are on.`);
  if (on.length > 0) return on[0].state === "always_on" ? on[0] : cell("on");
  if (off.length > 0) return off[0];
  const rest = cells.find((c) => c.state !== "not_available");
  return rest ?? cell("not_available", entry.notForReason);
}

/** The state of every module and sub-module for one role. */
export function resolveAccess(input: ResolveAccessInput): Record<string, AccessCell> {
  const ctx: Context = {
    role: input.role,
    byRole: deniedForRole(input.role, input.denies),
    byPlan: deniedByPlan(input.plan?.denied),
    plan: input.plan ?? {},
    switches: input.switches ?? {}
  };
  const out: Record<string, AccessCell> = {};
  for (const leaf of ACCESS_LEAVES) out[leaf.key] = leafCell(leaf, ctx);
  for (const [key, children] of CHILDREN) out[key] = moduleCell(BY_KEY.get(key)!, children.map((c) => out[c.key]));
  return out;
}

/** The sub-modules the workspace itself has switched off, for everybody. Always-on ones, Administration and settings pages are
 *  never among them, or nobody could switch anything back on. */
export function switchedOffModules(switches: AccessSwitches): string[] {
  return ACCESS_LEAVES.filter((e) => plannable(e) && !e.key.endsWith(".setup") && e.key !== "hr_settings" && e.switches.some((s) => switches[s] === false)).map((e) => e.key);
}

/* ---------- Connections ---------- */

export interface AccessDependents {
  /** Stop working without it, directly or through each other. */
  needsIt: string[];
  /** Keep working, with something missing. */
  worksWithIt: AccessLink[];
}

export function dependents(key: string): AccessDependents {
  const family = new Set([key, ...accessChildren(key).map((c) => c.key)]);
  const needsIt = [...closure([key], deniable, deniable).keys()].filter((k) => !family.has(k) && k !== BY_KEY.get(key)?.parent);
  const worksWithIt = ACCESS_CATALOGUE.flatMap((e) => (family.has(e.key) ? [] : e.worksWith.filter((w) => family.has(w.key)).map((w) => ({ key: e.key, loses: w.loses }))));
  return { needsIt, worksWithIt };
}

/** Everything `key` needs, directly or not. */
function neededBy(key: string): string[] {
  const found = new Set<string>();
  const visit = (k: string) => {
    const needs = [...(BY_KEY.get(k)?.needs ?? []), ...accessChildren(k).flatMap((c) => c.needs)];
    for (const need of needs) {
      if (found.has(need)) continue;
      found.add(need);
      visit(need);
    }
  };
  visit(key);
  return [...found];
}

export interface AccessChange {
  key: string;
  on: boolean;
}

export interface AccessImpact {
  /** Also stop for this role: they can't work without what is switched off. */
  alsoStops: { key: string; because: string }[];
  /** Stay on, with something missing. */
  loses: AccessLink[];
  /** Must be switched on too, or the change has no effect. */
  mustAlsoSwitchOn: string[];
}

/** What one change does to one role, before it is made. */
export function impact(role: RoleName, change: AccessChange, denies: RoleModuleDenies | null | undefined): AccessImpact {
  const before = deniedForRole(role, denies);
  if (change.on) {
    const mustAlsoSwitchOn = neededBy(change.key).filter((k) => before.has(k) && BY_KEY.get(k)!.roles.includes(role));
    return { alsoStops: [], loses: [], mustAlsoSwitchOn };
  }
  const after = deniedForRole(role, applyChange(denies, role, change));
  const offers = (k: string) => BY_KEY.get(k)!.roles.includes(role);
  const alsoStops = [...after].flatMap(([key, because]) => (because && !before.has(key) && offers(key) ? [{ key, because }] : []));
  const loses = dependents(change.key).worksWithIt.filter((w) => !after.has(w.key) && offers(w.key));
  return { alsoStops, loses, mustAlsoSwitchOn: [] };
}

function withRole(denies: RoleModuleDenies, key: string, role: RoleName): void {
  denies[key] = [...new Set([...(denies[key] ?? []), role])];
}
function withoutRole(denies: RoleModuleDenies, key: string, role: RoleName): void {
  const left = (denies[key] ?? []).filter((r) => r !== role);
  if (left.length > 0) denies[key] = left;
  else delete denies[key];
}

/** A new map with one switch changed. Switching a sub-module on inside a module that is off keeps its siblings off.
 *  Switching a module on or off clears the separate choices of its sub-modules. */
export function applyChange(denies: RoleModuleDenies | null | undefined, role: RoleName, change: AccessChange): RoleModuleDenies {
  const next: RoleModuleDenies = Object.fromEntries(Object.entries(denies ?? {}).map(([k, v]) => [k, [...v]]));
  const entry = BY_KEY.get(change.key);
  if (!entry || !deniable(entry) || role === "SUPER_ADMIN") return next;
  for (const child of accessChildren(change.key)) withoutRole(next, child.key, role);
  if (!change.on) {
    withRole(next, change.key, role);
    return next;
  }
  withoutRole(next, change.key, role);
  if (entry.parent && next[entry.parent]?.includes(role)) {
    withoutRole(next, entry.parent, role);
    for (const sibling of accessChildren(entry.parent)) if (sibling.key !== entry.key && deniable(sibling)) withRole(next, sibling.key, role);
  }
  return next;
}

/** The same, with everything it needs switched on as well. */
export function applyChangeWithNeeds(denies: RoleModuleDenies | null | undefined, role: RoleName, change: AccessChange): RoleModuleDenies {
  const keys = change.on ? impact(role, change, denies).mustAlsoSwitchOn : [];
  return [...keys, change.key].reduce<RoleModuleDenies>((map, key) => applyChange(map, role, { key, on: change.on }), denies ?? {});
}

/* ---------- Reading a stored or sent map ---------- */

export interface NormalisedDenies {
  denies: RoleModuleDenies;
  /** What was left out, each as one plain sentence. A save refuses when there is any. */
  problems: string[];
  /** Not a map at all. */
  malformed: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isRole = (value: unknown): value is RoleName => (ACCESS_ROLES as readonly unknown[]).includes(value);

function entryProblem(key: string): string | null {
  const entry = BY_KEY.get(key);
  if (!entry) return `"${key.slice(0, 60)}" is not a module.`;
  return entry.alwaysOn ? `${accessTitle(key)} is always on.` : null;
}

function rolesOf(key: string, value: unknown, problems: string[]): RoleName[] {
  const title = accessTitle(key);
  if (!Array.isArray(value)) {
    // One unreadable row: closed for everybody but super admins, who can always put it right.
    problems.push(`${title}: the list of roles can't be read.`);
    return ACCESS_ROLES.filter((r) => r !== "SUPER_ADMIN");
  }
  if (value.includes("SUPER_ADMIN")) problems.push(`${title} can't be switched off for super admins.`);
  if (!value.every(isRole)) problems.push(`${title}: a role is not known.`);
  return ACCESS_ROLES.filter((r) => r !== "SUPER_ADMIN" && value.includes(r));
}

/** Reads any value as a deny map. Unknown keys and roles, SUPER_ADMIN and always-on modules are left out and named in
 *  `problems`. Keys come back in catalogue order, so two equal choices always look the same. */
export function normaliseDenies(raw: unknown): NormalisedDenies {
  if (raw === null || raw === undefined) return { denies: {}, problems: [], malformed: false };
  if (!isRecord(raw)) return { denies: {}, problems: ["The role choices can't be read."], malformed: true };
  const problems = Object.keys(raw).map(entryProblem).filter((p): p is string => p !== null);
  const denies: RoleModuleDenies = {};
  for (const entry of ACCESS_CATALOGUE) {
    if (!deniable(entry) || !Object.hasOwn(raw, entry.key)) continue;
    const roles = rolesOf(entry.key, raw[entry.key], problems);
    if (roles.length > 0) denies[entry.key] = roles;
  }
  return { denies, problems, malformed: false };
}

export interface NormalisedPlanDenies {
  keys: string[];
  problems: string[];
}

/** The same for a plan's list of keys. */
export function normalisePlanDenies(raw: unknown): NormalisedPlanDenies {
  if (raw === null || raw === undefined) return { keys: [], problems: [] };
  if (!Array.isArray(raw)) return { keys: [], problems: ["The plan choices can't be read."] };
  const allowed = (key: unknown) => typeof key === "string" && BY_KEY.has(key) && plannable(BY_KEY.get(key)!);
  const problems = raw.filter((key) => !allowed(key)).map((key) => `"${String(key).slice(0, 60)}" can't be left out of a plan.`);
  return { keys: ACCESS_CATALOGUE.map((e) => e.key).filter((key) => raw.includes(key) && allowed(key)), problems };
}

/* ---------- Matching a request to its modules ---------- */

interface Rule {
  segments: readonly string[];
  /** null = every method. */
  method: string | null;
  /** Nothing under the address belongs to it. */
  exact: boolean;
  /** The sub-module, or null for a route that is open on purpose. */
  owner: string | null;
  reason: string | null;
}

export interface RouteMatch {
  /** Set = open to every signed-in person, and why. */
  open: string | null;
  /** The sub-modules that share the route. */
  owners: string[];
}

function parseRule(text: string, owner: string | null, reason: string | null, exact = false): Rule {
  const space = text.indexOf(" ");
  return {
    method: space < 0 ? null : text.slice(0, space),
    segments: text.slice(space + 1).split("/").filter(Boolean),
    owner,
    reason,
    exact
  };
}

function groupByFirst(rules: readonly Rule[]): Map<string, Rule[]> {
  const map = new Map<string, Rule[]>();
  for (const rule of rules) map.set(rule.segments[0], [...(map.get(rule.segments[0]) ?? []), rule]);
  return map;
}

const API_RULES = groupByFirst([...ACCESS_LEAVES.flatMap((e) => e.api.map((r) => parseRule(r, e.key, null))), ...ACCESS_OPEN_ROUTES.map((r) => parseRule(r.rule, null, r.reason, true))]);
const PAGE_RULES = groupByFirst([
  ...ACCESS_LEAVES.flatMap((e) => e.pages.map((p) => parseRule(p, e.key, null))),
  ...ACCESS_OPEN_PAGES.map((p) => parseRule(p, null, "Every person has this page."))
]);

function methodFits(rule: Rule, method: string): boolean {
  if (rule.method === null) return true;
  const reading = method === "GET" || method === "HEAD";
  if (rule.method === "GET") return reading;
  return rule.method === "WRITE" ? !reading : rule.method === method;
}
const lengthFits = (rule: Rule, length: number): boolean => (rule.exact ? rule.segments.length === length : rule.segments.length <= length);
const pathFits = (rule: Rule, segments: readonly string[]): boolean => lengthFits(rule, segments.length) && rule.segments.every((s, i) => s === "*" || s === segments[i]);

/** Longer wins; at the same length the one with a name where the other has a `*`. */
function compareRules(a: Rule, b: Rule): number {
  if (a.segments.length !== b.segments.length) return a.segments.length - b.segments.length;
  const at = a.segments.findIndex((s, i) => (s === "*") !== (b.segments[i] === "*"));
  if (at < 0) return 0;
  return a.segments[at] === "*" ? -1 : 1;
}

function bestMatch(rules: readonly Rule[]): RouteMatch | null {
  if (rules.length === 0) return null;
  const best = rules.reduce((top, rule) => (compareRules(rule, top) > 0 ? rule : top));
  const tied = rules.filter((rule) => compareRules(rule, best) === 0);
  return { open: tied.find((r) => r.owner === null)?.reason ?? null, owners: [...new Set(tied.flatMap((r) => (r.owner ? [r.owner] : [])))] };
}

/** The path in the shape the rules are written in: lower case, no empty segments. NOT decoded, on purpose: the router matches
 *  its literal segments against the raw path too, so "%6Dine" is an id there and must be one here. */
export const accessSegments = (path: string): string[] => path.toLowerCase().split("/").filter(Boolean);

/** Which sub-modules an API request belongs to. `path` with or without /api. null = the catalogue does not know it. */
export function matchAccessRoute(method: string, path: string): RouteMatch | null {
  const all = accessSegments(path);
  const segments = all[0] === "api" ? all.slice(1) : all;
  const verb = method.toUpperCase();
  return bestMatch((API_RULES.get(segments[0]) ?? []).filter((r) => methodFits(r, verb) && pathFits(r, segments)));
}

/** The same for a page of the app, "/app/tickets?x=1" included. */
export function matchAccessPage(link: string): RouteMatch | null {
  const segments = accessSegments(link.split(/[?#]/)[0]);
  return bestMatch((PAGE_RULES.get(segments[0]) ?? []).filter((r) => pathFits(r, segments)));
}

/** The roles a sub-module can be given to. Empty for an unknown key. */
export const rolesOffered = (key: string): readonly RoleName[] => BY_KEY.get(key)?.roles ?? [];

/** All owners are off for this role. One that the role can't have anyway does not keep the route open. */
export function ownersClosed(owners: readonly string[], denied: DeniedKeys, role: string): boolean {
  const offered = owners.filter((key) => (BY_KEY.get(key)?.roles as readonly string[] | undefined)?.includes(role));
  const relevant = offered.length > 0 ? offered : owners;
  return relevant.length > 0 && relevant.every((key) => denied.has(key));
}

/** Can this role open the page? Unknown pages are left to the page itself. */
export function isPageOpen(link: string, denied: DeniedKeys, role: string): boolean {
  if (denied.size === 0) return true;
  const match = matchAccessPage(link);
  return !match || match.open !== null || !ownersClosed(match.owners, denied, role);
}

/* ---------- Permission keys ---------- */

const KEY_USERS = new Map<string, string[]>();
for (const leaf of ACCESS_LEAVES) for (const key of leaf.permissions) KEY_USERS.set(key, [...(KEY_USERS.get(key) ?? []), leaf.key]);

/** The keys a role keeps: one goes when every sub-module that uses it is off for the role. */
export function keptPermissions(held: readonly string[], denied: DeniedKeys, role: string): string[] {
  if (denied.size === 0) return [...held];
  return held.filter((key) => {
    const users = KEY_USERS.get(key);
    return !users || !ownersClosed(users, denied, role);
  });
}

/** The keys to leave out for one request on a shared route: those that only its switched-off owners use there. Without this an
 *  HR person whose "HR cases" is off could still read other people's cases through the shared "Ask HR" route. */
export function borrowedPermissions(match: RouteMatch, denied: DeniedKeys): string[] {
  const off = match.owners.filter((key) => denied.has(key)).flatMap((key) => BY_KEY.get(key)!.permissions);
  if (off.length === 0) return [];
  const still = new Set<string>(match.owners.filter((key) => !denied.has(key)).flatMap((key) => BY_KEY.get(key)!.permissions));
  return off.filter((key) => !still.has(key));
}

/* ---------- Emails ---------- */

const EMAIL_OWNERS = new Map<string, string[]>();
for (const leaf of ACCESS_LEAVES) for (const key of leaf.emails) EMAIL_OWNERS.set(key, [...(EMAIL_OWNERS.get(key) ?? []), leaf.key]);

/** The sub-modules an email belongs to. Empty = it is never held back. */
export function emailOwners(templateKey: string): readonly string[] {
  return ACCESS_OUTSIDE_EMAILS.includes(templateKey) ? [] : (EMAIL_OWNERS.get(templateKey) ?? []);
}

/* ---------- What the settings screen gets (GET, POST preview and PUT /api/settings/role-access) ---------- */

export interface AccessMenuItem {
  key: string;
  title: string;
  page: string;
}
export interface AccessMenuGroup {
  area: string;
  title: string;
  items: AccessMenuItem[];
}

/** The menu a role would see: the pages of everything that is on for it. What only the people named for it can open is left out:
 *  its cell is "on" with the reason why. */
export function accessMenu(cells: Readonly<Record<string, AccessCell>>, areaTitle: (area: string) => string): AccessMenuGroup[] {
  const groups = new Map<string, AccessMenuGroup>();
  for (const leaf of ACCESS_LEAVES) {
    const cell = cells[leaf.key];
    const seen = cell?.state === "always_on" || (cell?.state === "on" && cell.reason === null);
    if (!seen || leaf.pages.length === 0) continue;
    const group = groups.get(leaf.area) ?? { area: leaf.area, title: areaTitle(leaf.area), items: [] };
    if (!group.items.some((i) => i.page === leaf.pages[0])) group.items.push({ key: leaf.key, title: leaf.title, page: leaf.pages[0] });
    groups.set(leaf.area, group);
  }
  return [...groups.values()];
}

export interface RoleAccessView {
  /** Send it back with a save. Another value on the server means somebody saved in between. */
  version: string;
  /** What is switched off. `{}` = standard. */
  denies: RoleModuleDenies;
  /** The stored choices could not be read, so nothing is switched off by them. Saving puts it right. */
  unreadable: boolean;
  states: Record<RoleName, Record<string, AccessCell>>;
  plan: { capabilities: Record<string, boolean>; denied: string[] };
  switches: AccessSwitches;
  /** Active people: `active` work in the role now, `held` can switch to it. */
  people: Record<RoleName, { active: number; held: number }>;
}

export interface RoleAccessOpenApprovals {
  key: string;
  title: string;
  /** Waiting for a decision by somebody whose role loses the module. */
  count: number;
  /** How many people they wait for. */
  people: number;
}

/** Where requests made after the save go, when the person who would have decided them has the role. */
export interface RoleAccessNewRequests {
  key: string;
  title: string;
  /** NOBODY: they stay undecided until somebody is chosen by hand. */
  goesTo: "OTHERS" | "NOBODY";
  /** A sentence, to be shown as it is. */
  who: string;
}

/** Waiting work the preview can't count. */
export interface RoleAccessNotCounted {
  key: string;
  title: string;
  /** What it is, as in "Scorecards for interviews". */
  what: string;
}

/** People whose own requests nobody could decide after the save. They may not decide them themselves, so they would wait. */
export interface RoleAccessOwnUndecided {
  key: string;
  title: string;
  people: { id: string; name: string }[];
}

export interface RoleAccessRolePreview {
  role: RoleName;
  /** Active people who work in the role now. They notice it at once. */
  people: number;
  /** Goes off with this save. `because` = the needed module that is off, null when it was chosen. */
  stops: { key: string; because: string | null }[];
  /** Comes back with this save. */
  starts: string[];
  /** Chosen on, but still off until `needs` is on as well. */
  mustAlsoSwitchOn: { key: string; needs: string[] }[];
  /** Stays on, with something missing. */
  loses: AccessLink[];
  openApprovals: RoleAccessOpenApprovals[];
  /** Where new requests go for the modules in `stops` that people of the role decide in. */
  newRequests: RoleAccessNewRequests[];
  /** Work of the modules in `stops` that may be waiting too, but is not in `openApprovals`. */
  notCounted: RoleAccessNotCounted[];
  /** Who would be left without anybody to decide their own hours or leave. */
  ownUndecided: RoleAccessOwnUndecided[];
  menu: AccessMenuGroup[];
  states: Record<string, AccessCell>;
}

export interface RoleAccessPreview {
  version: string;
  denies: RoleModuleDenies;
  /** Only the roles something changes for, plus the one asked for in `role`. */
  roles: RoleAccessRolePreview[];
}
