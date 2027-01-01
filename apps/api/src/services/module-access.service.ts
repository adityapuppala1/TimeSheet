/**
 * WHAT: which modules the acting person has lost, through "Roles & access" (per role) or through the plan's sub-module
 * choices, and the one guard that enforces it (called by requireAuth in middleware/auth.ts).
 * The catalogue and every rule are in packages/shared/src/access-catalogue.ts and access-rules.ts. Reading, previewing and
 * saving the choices is role-access.service.ts; this file is on the path of every request, so it stays small.
 *
 * COST: one cached read per workspace every CACHE_TTL_MS. A save clears it at once in this process.
 *
 * WHEN THE STORED CHOICES CAN'T BE READ. Super admins always pass, so somebody can always repair it.
 *  - One unreadable row: that module closes for everybody else (normaliseDenies). The damage stays that small.
 *  - The whole column is not a map: nobody can tell what was off. The last good copy stays in force; without one nothing is
 *    off, because closing everything would lock out every person over one bad value. It is logged, and the screen says so.
 *  - The database read fails: the last good copy, else 503 "try again" for everybody but super admins. That passes by itself.
 */
import {
  accessTitle,
  borrowedPermissions,
  deniedByPlan,
  deniedForRole,
  emailOwners,
  isPageOpen,
  keptPermissions,
  matchAccessRoute,
  normaliseDenies,
  ownersClosed,
  resolveHeldRoles,
  rolesOffered,
  type DeniedKeys,
  type RouteMatch,
  type RoleModuleDenies,
  type RoleName
} from "@timesheet/shared";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { EXTERNAL_CLOSED_MODULES, isClosedAddress, isOpenAddress, isOutsider } from "./external-access.js";
import { getSubModuleDenies } from "./plan-limits.service.js";

const CACHE_TTL_MS = 5_000;
const SETTINGS_ID = "global";
const NOTHING: DeniedKeys = new Map();

export interface ModuleRules {
  denies: RoleModuleDenies;
  unreadable: boolean;
  plan: DeniedKeys;
  /** What each role lost, worked out once per read. */
  roles: Map<string, DeniedKeys>;
}

const cache = new Map<string, { fetchedAt: number; rules: ModuleRules }>();
/** Saves seen per workspace. A read that began before a save must not be kept as if it were the new state. */
const saves = new Map<string, number>();

async function readRules(orgId: string, lastGood: ModuleRules | undefined): Promise<ModuleRules> {
  const [row, planKeys] = await Promise.all([
    prisma.globalNotificationSettings.findUnique({ where: { id: SETTINGS_ID }, select: { roleModuleDenies: true } }),
    getSubModuleDenies(orgId)
  ]);
  const read = normaliseDenies(row?.roleModuleDenies);
  if (read.problems.length > 0) console.error(`[module-access] the stored role choices have ${read.problems.length} problem(s): ${read.problems[0]}`);
  const denies = read.malformed ? (lastGood?.denies ?? {}) : read.denies;
  return { denies, unreadable: read.malformed, plan: deniedByPlan(planKeys), roles: new Map() };
}

/** The choices in force for this workspace. */
export async function getModuleRules(): Promise<ModuleRules> {
  const { orgId } = requireTenantContext();
  const cached = cache.get(orgId);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached.rules;
  const savesBefore = saves.get(orgId) ?? 0;
  const fetchedNow = () => ((saves.get(orgId) ?? 0) === savesBefore ? Date.now() : 0);
  try {
    const rules = await readRules(orgId, cached?.rules);
    cache.set(orgId, { fetchedAt: fetchedNow(), rules });
    return rules;
  } catch (error) {
    if (!cached) throw error;
    console.error("[module-access] the role choices could not be read again; the last good copy stays in force");
    // After a save the copy is known to be old: every request tries again until one read succeeds.
    cache.set(orgId, { fetchedAt: cached.fetchedAt === 0 ? 0 : fetchedNow(), rules: cached.rules });
    return cached.rules;
  }
}

/** The next request reads again, and every request until that read succeeds. The copy is kept: when the database can't be read
 *  just after a save, the choices before it stay in force instead of a 503 for everybody. */
export function clearModuleRules(): void {
  clearModuleRulesFor(requireTenantContext().orgId);
}

/** The same for a workspace named by id: the platform console saves without a workspace around it. */
export function clearModuleRulesFor(orgId: string): void {
  saves.set(orgId, (saves.get(orgId) ?? 0) + 1);
  const cached = cache.get(orgId);
  if (cached) cache.set(orgId, { ...cached, fetchedAt: 0 });
}

/** After a plan was changed: every workspace this process knows reads again. Other processes follow within CACHE_TTL_MS. */
export function clearAllModuleRules(): void {
  for (const orgId of cache.keys()) clearModuleRulesFor(orgId);
}

/** For the doors without a signed-in person: whether the workspace's plan still has this module or part, what it needs included.
 *  Columns of the plan are checked where they always were; this is about parts that were left out by name. */
export async function isSubModuleAllowed(key: string): Promise<boolean> {
  return !(await getModuleRules()).plan.has(key);
}

/** The same as a refusal, for a caller who knows the workspace: an API key or an integration. */
export async function assertInPlan(key: string): Promise<void> {
  if (!(await isSubModuleAllowed(key))) throw notInPlan(key);
}

/** What the plan leaves out for everybody, so a page can say "not in your plan" instead of naming the role. */
export async function planDeniedModules(): Promise<string[]> {
  return [...(await getModuleRules()).plan.keys()];
}

function roleDenied(rules: ModuleRules, role: string): DeniedKeys {
  const known = rules.roles.get(role);
  if (known) return known;
  const denied = deniedForRole(role, rules.denies);
  rules.roles.set(role, denied);
  return denied;
}

function everythingDenied(rules: ModuleRules, role: string): DeniedKeys {
  const byRole = roleDenied(rules, role);
  if (rules.plan.size === 0) return byRole;
  return byRole.size === 0 ? rules.plan : new Map([...rules.plan, ...byRole]);
}

/** What this role has lost, through the role choices and the plan. */
export async function deniedModulesFor(role: string): Promise<DeniedKeys> {
  return everythingDenied(await getModuleRules(), role);
}

/* ---------- The guard ---------- */

export interface AccessRequest {
  method: string;
  originalUrl: string;
  baseUrl?: string;
  path?: string;
}
export interface Access {
  permissions: string[];
  deniedModules: string[];
}

/** The path Express matched. `baseUrl + path` rather than a second parse of the raw URL, so the guard and the router can't
 *  read one address in two ways ("http://host/api/x", "#", backslashes). Never `path` alone: the mount point is missing there. */
function matchedPath(req: AccessRequest): string {
  if (typeof req.baseUrl === "string" && typeof req.path === "string") return req.baseUrl + req.path;
  return req.originalUrl.split(/[?#]/)[0];
}

const offForRole = (key: string | undefined) =>
  new AppError(403, key ? `Your role can't use "${accessTitle(key)}". Ask a super admin if you need it.` : "Your role can't use this. Ask a super admin if you need it.", { code: "MODULE_OFF_FOR_ROLE" });
const closedForExternal = () => new AppError(403, "This is only for the company's own people, and yours is an external account. Ask a super admin if you need it.", { code: "CLOSED_FOR_EXTERNAL" });
const notInPlan = (key: string) => new AppError(403, `"${accessTitle(key)}" is not in your plan.`, { code: "MODULE_NOT_IN_PLAN" });

async function rulesForRequest(role: string): Promise<ModuleRules | null> {
  try {
    return await getModuleRules();
  } catch (error) {
    if (role === "SUPER_ADMIN") return null;
    console.error("[module-access] the role choices can't be read", error instanceof Error ? error.name : "");
    throw new AppError(503, "The app can't check your access right now. Try again in a moment.", { code: "ACCESS_CHECK_UNAVAILABLE" });
  }
}

/** What the role and the plan leave out, and for an external account also what is only for the company's own people. */
const withExternal = (denied: DeniedKeys, role: string, accountType: string | undefined): DeniedKeys =>
  isOutsider(role, accountType) ? new Map([...denied, ...EXTERNAL_CLOSED_MODULES.filter((key) => !denied.has(key)).map((key) => [key, null] as const)]) : denied;

/** Refuses a request to a module the active role has lost, and says which permission keys it keeps for this request. */
export async function checkModuleAccess(req: AccessRequest, role: string, held: string[], accountType?: string): Promise<Access> {
  const rules = await rulesForRequest(role);
  const denied = rules ? withExternal(everythingDenied(rules, role), role, accountType) : NOTHING;
  // A copy, here and in keptPermissions: `held` is the list kept for everybody with this role (middleware/auth.ts, rolesKept).
  if (!rules || denied.size === 0) return { permissions: [...held], deniedModules: [] };

  const match = matchAccessRoute(req.method, matchedPath(req));
  assertRouteOpen(match, rules, role);
  if (isOutsider(role, accountType) && isShutForOutsider(req, match, denied, role)) throw closedForExternal();
  const borrowed = match ? borrowedPermissions(match, denied) : [];
  return { permissions: keptPermissions(held, denied, role).filter((key) => !borrowed.includes(key)), deniedModules: [...denied.keys()] };
}

function isShutForOutsider(req: AccessRequest, match: RouteMatch | null, denied: DeniedKeys, role: string): boolean {
  const path = matchedPath(req);
  if (isOpenAddress(req.method, path)) return false;
  return isClosedAddress(path) || (match?.open === null && ownersClosed(match.owners, denied, role));
}

function assertRouteOpen(match: RouteMatch | null, rules: ModuleRules, role: string): void {
  if (!match) {
    // Only an address the catalogue does not know, which is a 404 today (tests/unit/role-access-routes.test.ts).
    if (role !== "SUPER_ADMIN" && roleDenied(rules, role).size > 0) throw offForRole(undefined);
  } else if (match.open === null && ownersClosed(match.owners, everythingDenied(rules, role), role)) {
    throw ownersClosed(match.owners, rules.plan, role) ? notInPlan(match.owners[0]) : offForRole(match.owners[0]);
  }
}

/**
 * The same without a request: for MCP, workers and the sign-in answer.
 * `agent`: an AI teammate's own account. It has the role Employee only because every account needs one, so a choice made about
 * employees must not quietly stop it; what the plan leaves out still does. The person it works for is checked where a run is
 * queued and started (moduleOffForRun).
 */
export async function accessOf(role: string, held: string[], agent = false, accountType?: string): Promise<Access> {
  const denied = agent ? (await getModuleRules()).plan : withExternal(await deniedModulesFor(role), role, accountType);
  return { permissions: keptPermissions(held, denied, role), deniedModules: [...denied.keys()] };
}

/* ---------- For services that answer for several modules at once ---------- */

/** True when the person still has the module. Callers that carry no list (tests, system work) are not restricted. */
export function hasModule(actor: { deniedModules?: readonly string[] } | null | undefined, key: string): boolean {
  return !actor?.deniedModules?.includes(key);
}

/** For a service that decides after the guard: the rules were read for this request, so the copy says whether it is the plan. */
export function planLeavesOut(key: string): boolean {
  try {
    return cache.get(requireTenantContext().orgId)?.rules.plan.has(key) ?? false;
  } catch {
    return false; // no workspace around: a test of the service alone
  }
}
export const moduleOff = (key: string): AppError => (planLeavesOut(key) ? notInPlan(key) : offForRole(key));
/** Why this person's work can't run now, in words for the run's record, or null. `keys`: every module it uses. */
export function moduleOffForRun(person: { name: string; deniedModules?: readonly string[] } | null, keys: readonly string[]): string | null {
  const off = person ? keys.find((key) => !hasModule(person, key)) : undefined;
  if (!off) return null;
  if (planLeavesOut(off)) return `Skipped: "${accessTitle(off)}" is not in your plan.`;
  return `Skipped: ${person!.name} can't use "${accessTitle(off)}" any more. A super admin can switch it on under Roles & access.`;
}

/** For a route that serves two sides: refuses the side whose module this person has lost. */
export function assertModule(actor: { deniedModules?: readonly string[] } | null | undefined, key: string): void {
  if (!hasModule(actor, key)) throw moduleOff(key);
}

export async function roleHasModule(role: string, key: string): Promise<boolean> {
  return !(await deniedModulesFor(role)).has(key);
}

/* ---------- Mail and notices ---------- */

/** Something goes to a person as long as ONE of the roles they hold still has the module: they can switch to that role to
 *  open it. The same rule as the per-role email choices (notify.service.ts). */
function lostForAll(rules: ModuleRules, heldRoles: readonly string[], accountType: string | undefined, lost: (denied: DeniedKeys, role: string) => boolean): boolean {
  return heldRoles.length > 0 && heldRoles.every((role) => lost(withExternal(everythingDenied(rules, role), role, accountType), role));
}

const nothingIsOff = (rules: ModuleRules) => rules.plan.size === 0 && Object.keys(rules.denies).length === 0;

/** A notice or its email belongs only to modules this person has lost in every role they hold. A failed read lets it through:
 *  a notice too many is better than an approval nobody hears of, and the page behind it is guarded anyway. */
export async function isNoticeHeldBack(heldRoles: readonly string[], notice: { templateKey?: string; link?: string | null; accountType?: string }): Promise<boolean> {
  const { accountType } = notice;
  const rules = await getModuleRules().catch(() => null);
  if (!rules || (nothingIsOff(rules) && accountType !== "EXTERNAL")) return false;
  const owners = notice.templateKey ? emailOwners(notice.templateKey) : [];
  return lostForAll(rules, heldRoles, accountType, (denied, role) => {
    const pageShut = Boolean(notice.link) && !isPageOpen(notice.link!, denied, role);
    if (owners.length === 0) return pageShut;
    // An external account gets no notice that leads to a closed page, whatever it is about.
    return ownersClosed(owners, denied, role) || (isOutsider(role, accountType) && pageShut);
  });
}

const ROLES_OF = { id: true, email: true, accountType: true, role: { select: { name: true } }, userRoles: { select: { role: { select: { name: true } } } } } as const;
type PersonRoles = { role: { name: string }; userRoles: { role: { name: string } }[] };
const heldBy = (p: PersonRoles) => resolveHeldRoles(p.role.name as RoleName, p.userRoles.map((r) => r.role.name as RoleName));

/** Of these people, the ones a notice still reaches. */
export async function keepReachable(userIds: readonly string[], notice: { templateKey?: string; link?: string | null }): Promise<string[]> {
  const rules = userIds.length > 0 ? await getModuleRules().catch(() => null) : null;
  if (!rules) return [...userIds];
  // With nothing switched off it can only be about external accounts.
  const who = nothingIsOff(rules) ? { accountType: "EXTERNAL" as const } : {};
  const people = await prisma.user.findMany({ where: { id: { in: [...userIds] }, ...who }, select: ROLES_OF });
  const held = await Promise.all(people.map(async (p) => ((await isNoticeHeldBack(heldBy(p), { ...notice, accountType: p.accountType })) ? p.id : null)));
  return userIds.filter((id) => !held.includes(id));
}

/* ---------- Approvers ---------- */

/** Does one of the held roles still open the module? Only the roles it is offered to count: a manager who also works as an
 *  employee does not keep "Approve time" through that. When it is offered to none of them, the person reached it through
 *  something else (being somebody's manager), which no role choice took away. */
function keepsModule(rules: ModuleRules, heldRoles: readonly RoleName[], key: string): boolean {
  const offered = heldRoles.filter((role) => rolesOffered(key).includes(role));
  return offered.length === 0 ? !rules.plan.has(key) : offered.some((role) => !everythingDenied(rules, role).has(key));
}

/** Of these people, the ones who can still use the module, through any role they hold. New requests go only to them: somebody
 *  who lost it could neither open nor decide one, and would not even be told. A failed read keeps everybody. */
export async function keepWithModule(userIds: readonly string[], key: string): Promise<string[]> {
  const rules = userIds.length > 0 ? await getModuleRules().catch(() => null) : null;
  if (!rules || nothingIsOff(rules)) return [...userIds];
  const people = await prisma.user.findMany({ where: { id: { in: [...new Set(userIds)] } }, select: ROLES_OF });
  const lost = new Set(people.filter((p) => !keepsModule(rules, heldBy(p), key)).map((p) => p.id));
  return userIds.filter((id) => !lost.has(id));
}

/** The named approver of a new request, or null when there is none or they lost the module: then it goes to the fallback pool. */
export async function approverWithModule(userId: string | null | undefined, key: string): Promise<string | null> {
  return userId ? ((await keepWithModule([userId], key))[0] ?? null) : null;
}

/**
 * moduleOffForRun for somebody who is not at the screen: whoever built a workflow. Any role they hold counts, as for approvers:
 * a super admin who works as a manager for an afternoon has not lost the workflows they built.
 */
export async function moduleLostForRun(userId: string, keys: readonly string[]): Promise<string | null> {
  const rules = await getModuleRules();
  if (keys.length === 0 || nothingIsOff(rules)) return null;
  const [person] = await prisma.user.findMany({ where: { id: { in: [userId] } }, select: { ...ROLES_OF, name: true, isAgent: true } });
  if (!person) return null;
  const lost = keys.find((key) => (person.isAgent ? rules.plan.has(key) : !keepsModule(rules, heldBy(person), key)));
  return lost ? moduleOffForRun({ name: person.name, deniedModules: [lost] }, [lost]) : null;
}

/** The same for mail sent straight to an address. Only when every address belongs to a colleague who lost the module. */
export async function isMailHeldBack(addresses: readonly string[], templateKey: string): Promise<boolean> {
  if (emailOwners(templateKey).length === 0 || addresses.length === 0) return false;
  const rules = await getModuleRules().catch(() => null);
  if (!rules) return false;
  const people = await prisma.user.findMany({ where: { email: { in: [...addresses] }, deletedAt: null }, select: ROLES_OF });
  if (people.length < new Set(addresses).size) return false;
  const verdicts = await Promise.all(people.map((p) => isNoticeHeldBack(heldBy(p), { templateKey, accountType: p.accountType })));
  return verdicts.every(Boolean);
}
