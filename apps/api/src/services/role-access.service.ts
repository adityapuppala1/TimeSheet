/**
 * WHAT: "Roles & access" in Workspace settings: read, preview and save which modules each role has lost.
 * The catalogue and the rules are shared (packages/shared/src/access-catalogue.ts, access-rules.ts); what enforces them is
 * module-access.service.ts. Super admins only (controllers/role-access.controller.ts).
 *
 * TWO PEOPLE AT ONCE: the screen sends back the `version` it read. It is made from the choices themselves, not from the row's
 * updatedAt, because the email settings share that row. The save reads the row under a lock and answers 409 when it differs.
 */
import { Prisma } from "@prisma/client";
import {
  ACCESS_AREAS,
  ACCESS_CATALOGUE,
  ACCESS_ROLE_LABELS,
  accessMenu,
  accessTitle,
  impact,
  normaliseDenies,
  resolveAccess,
  type AccessCell,
  type AccessLink,
  type AccessPlan,
  type AccessSwitches,
  type RoleAccessPreview,
  type RoleAccessRolePreview,
  type RoleAccessView,
  type RoleModuleDenies,
  type RoleName,
  roles as ALL_ROLES
} from "@timesheet/shared";
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { runInBackground } from "../utils/run-in-background.js";
import { tellRoleHolders } from "./admin-notices.js";
import { auditTx } from "./audit.service.js";
import { holderWhere } from "./hr-recipients.js";
import { summaryListHtml, templates } from "./mail-templates.js";
import { clearModuleRules } from "./module-access.service.js";
import { dispatchTransactional, getGlobalNotificationSettings } from "./notify.service.js";
import { getPlanningEntitlements, getSubModuleDenies } from "./plan-limits.service.js";
import { countOpenApprovals, newRequestRoutes, notCountedWork } from "./role-access-approvals.js";
import { ownRequestsUndecided } from "./role-access-undecided.js";
import { readSwitches } from "./workspace-switches.service.js";

const SETTINGS_ID = "global";
const SETTINGS_PATH = "/app/settings?tab=access";
/** Rows of the email and notice before "and N more". */
const LINES_SHOWN = 12;

const previewBody = z.strictObject({ denies: z.unknown(), role: z.enum(ALL_ROLES).optional() });
const saveBody = z.strictObject({ denies: z.unknown(), version: z.string().min(1).max(64) });

/* ---------- Reading ---------- */

const versionOf = (denies: RoleModuleDenies): string => createHash("sha256").update(JSON.stringify(denies)).digest("hex").slice(0, 16);

type Reader = Pick<Prisma.TransactionClient, "globalNotificationSettings">;
async function readStored(db: Reader): Promise<{ denies: RoleModuleDenies; unreadable: boolean }> {
  const row = await db.globalNotificationSettings.findUnique({ where: { id: SETTINGS_ID }, select: { roleModuleDenies: true } });
  const read = normaliseDenies(row?.roleModuleDenies);
  return { denies: read.denies, unreadable: read.malformed };
}

/** Only the capabilities the catalogue speaks of. */
async function readPlan(): Promise<Required<Pick<RoleAccessView, "plan">>["plan"]> {
  const { orgId } = requireTenantContext();
  const [entitlements, denied] = await Promise.all([getPlanningEntitlements(orgId), getSubModuleDenies(orgId)]);
  const named = new Set(ACCESS_CATALOGUE.flatMap((e) => e.plan));
  const capabilities = Object.fromEntries(Object.entries(entitlements).flatMap(([key, value]) => (named.has(key) ? [[key, Boolean(value)]] : [])));
  return { capabilities, denied };
}

interface Workspace {
  plan: RoleAccessView["plan"];
  switches: AccessSwitches;
}
async function readWorkspace(): Promise<Workspace> {
  const [plan, switches] = await Promise.all([readPlan(), readSwitches()]);
  return { plan, switches };
}

const ACTIVE_PERSON = { status: "ACTIVE", deletedAt: null, isAgent: false } as const;

async function countPeople(): Promise<RoleAccessView["people"]> {
  const people = await prisma.user.findMany({ where: ACTIVE_PERSON, select: { role: { select: { name: true } }, userRoles: { select: { role: { select: { name: true } } } } } });
  const counts = Object.fromEntries(ALL_ROLES.map((role) => [role, { active: 0, held: 0 }])) as RoleAccessView["people"];
  for (const person of people) {
    counts[person.role.name].active += 1;
    for (const role of new Set([person.role.name, ...person.userRoles.map((r) => r.role.name)])) counts[role].held += 1;
  }
  return counts;
}

const statesOf = (role: RoleName, denies: RoleModuleDenies, ws: { plan: AccessPlan; switches: AccessSwitches }) => resolveAccess({ role, denies, ...ws });

export async function getRoleAccess(): Promise<RoleAccessView> {
  const [stored, ws, people] = await Promise.all([readStored(prisma), readWorkspace(), countPeople()]);
  const states = Object.fromEntries(ALL_ROLES.map((role) => [role, statesOf(role, stored.denies, ws)])) as RoleAccessView["states"];
  return { version: versionOf(stored.denies), ...stored, states, plan: ws.plan, switches: ws.switches, people };
}

/* ---------- Preview ---------- */

/** A map with anything in it that can't be stored is refused, each reason named. */
function readDenies(raw: unknown): RoleModuleDenies {
  if (raw === undefined) throw new AppError(400, "Send the role choices.", { code: "ROLE_ACCESS_INVALID" });
  const { denies, problems } = normaliseDenies(raw);
  if (problems.length > 0) throw new AppError(400, problems.slice(0, 3).join(" "), { code: "ROLE_ACCESS_INVALID", details: { problems: problems.slice(0, 20) } });
  return denies;
}

const isOn = (cell: AccessCell | undefined) => cell?.state === "on" || cell?.state === "always_on";
const parentKeys = new Set(ACCESS_CATALOGUE.map((e) => e.parent));
const leafKeys = ACCESS_CATALOGUE.filter((e) => !parentKeys.has(e.key)).map((e) => e.key);
const areaTitle = (area: string) => ACCESS_AREAS.find((a) => a.key === area)?.title ?? area;

/** What the role is denied in its own name, modules and sub-modules. */
const chosenFor = (denies: RoleModuleDenies, role: RoleName) => new Set(Object.keys(denies).filter((key) => denies[key].includes(role)));

function losesFor(role: RoleName, stops: readonly { key: string }[], denies: RoleModuleDenies, after: Record<string, AccessCell>): AccessLink[] {
  const found = stops.flatMap((s) => impact(role, { key: s.key, on: false }, denies).loses).filter((link) => isOn(after[link.key]));
  return [...new Map(found.map((link) => [`${link.key}:${link.loses}`, link])).values()];
}

/** Chosen on by this save, yet still off because something it needs is off. */
function stillBlocked(role: RoleName, before: RoleModuleDenies, denies: RoleModuleDenies): { key: string; needs: string[] }[] {
  const was = chosenFor(before, role);
  const now = chosenFor(denies, role);
  return [...was].filter((key) => !now.has(key)).flatMap((key) => {
    const needs = impact(role, { key, on: true }, denies).mustAlsoSwitchOn;
    return needs.length > 0 ? [{ key, needs }] : [];
  });
}

interface RoleDraft {
  role: RoleName;
  before: RoleModuleDenies;
  denies: RoleModuleDenies;
  ws: Workspace;
  people: number;
}

/** Does a role have a module under these choices? Each role is worked out once. */
function roleHas(denies: RoleModuleDenies, ws: Workspace): (role: RoleName, key: string) => boolean {
  const seen = new Map<RoleName, Record<string, AccessCell>>();
  return (role, key) => {
    const states = seen.get(role) ?? statesOf(role, denies, ws);
    seen.set(role, states);
    return isOn(states[key]);
  };
}

async function previewRole({ role, before, denies, ws, people }: RoleDraft): Promise<RoleAccessRolePreview> {
  const was = statesOf(role, before, ws);
  const states = statesOf(role, denies, ws);
  const stops = leafKeys.filter((key) => isOn(was[key]) && !isOn(states[key])).map((key) => ({ key, because: states[key].because }));
  const stopped = stops.map((s) => s.key);
  const after = roleHas(denies, ws);
  return {
    role,
    people,
    stops,
    starts: leafKeys.filter((key) => !isOn(was[key]) && isOn(states[key])),
    mustAlsoSwitchOn: stillBlocked(role, before, denies),
    loses: losesFor(role, stops, denies, states),
    openApprovals: await countOpenApprovals(role, stopped),
    newRequests: await newRequestRoutes(stopped, after),
    notCounted: notCountedWork(stopped),
    ownUndecided: await ownRequestsUndecided(stopped, roleHas(before, ws), after),
    menu: accessMenu(states, areaTitle),
    states
  };
}

const sameChoices = (role: RoleName, a: RoleModuleDenies, b: RoleModuleDenies) => {
  const left = chosenFor(a, role);
  const right = chosenFor(b, role);
  return left.size === right.size && [...left].every((key) => right.has(key));
};

export async function previewRoleAccess(body: unknown): Promise<RoleAccessPreview> {
  const input = previewBody.parse(body ?? {});
  const denies = readDenies(input.denies);
  const [stored, ws, counts] = await Promise.all([readStored(prisma), readWorkspace(), countPeople()]);
  const wanted = ALL_ROLES.filter((role) => role === input.role || !sameChoices(role, stored.denies, denies));
  const roles = await Promise.all(wanted.map((role) => previewRole({ role, before: stored.denies, denies, ws, people: counts[role].active })));
  return { version: versionOf(stored.denies), denies, roles };
}

/* ---------- Saving ---------- */

export interface RoleAccessChange {
  role: RoleName;
  off: string[];
  on: string[];
}

export function changesBetween(before: RoleModuleDenies, after: RoleModuleDenies): RoleAccessChange[] {
  return ALL_ROLES.flatMap((role) => {
    const was = chosenFor(before, role);
    const now = chosenFor(after, role);
    const off = [...now].filter((key) => !was.has(key));
    const on = [...was].filter((key) => !now.has(key));
    return off.length + on.length > 0 ? [{ role, off, on }] : [];
  });
}

/** "Manager: Leave: Work from home switched off." One line per module, for the email. */
export function changeLines(changes: readonly RoleAccessChange[]): string[] {
  const lines = changes.flatMap((c) => [
    ...c.off.map((key) => `${ACCESS_ROLE_LABELS[c.role]}: "${accessTitle(key)}" switched off.`),
    ...c.on.map((key) => `${ACCESS_ROLE_LABELS[c.role]}: "${accessTitle(key)}" switched on.`)
  ]);
  if (lines.length <= LINES_SHOWN) return lines;
  return [...lines.slice(0, LINES_SHOWN), `And ${lines.length - LINES_SHOWN} more.`];
}

export interface RoleAccessActor {
  id: string;
  name: string;
}

/** The other super admins hear of it, in the app and by email. A failure never undoes the save. */
async function tellSuperAdmins(actor: RoleAccessActor, changes: readonly RoleAccessChange[]): Promise<void> {
  const roleNames = changes.map((c) => ACCESS_ROLE_LABELS[c.role]).join(", ");
  await tellRoleHolders(["SUPER_ADMIN"], actor.id, { title: "Role access was changed", body: `${actor.name} changed what these roles can use: ${roleNames}.`, link: SETTINGS_PATH });
  const others = await prisma.user.findMany({ where: { ...holderWhere(["SUPER_ADMIN"]), id: { not: actor.id } }, select: { name: true, email: true } });
  const summaryHtml = summaryListHtml(changeLines(changes));
  for (const person of others) {
    const vars = { name: person.name, actorName: actor.name, summaryHtml };
    await dispatchTransactional({
      to: person.email,
      templateKey: "account.role_access_changed",
      vars,
      fallback: { subject: "Role access was changed", html: templates.roleAccessChanged(vars) },
      skipBcc: true
    });
  }
}

export async function saveRoleAccess(actor: RoleAccessActor, body: unknown): Promise<RoleAccessView> {
  const input = saveBody.parse(body ?? {});
  const denies = readDenies(input.denies);
  await getGlobalNotificationSettings(); // makes the row on a workspace that has none yet
  const changes = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM GlobalNotificationSettings WHERE id = ${SETTINGS_ID} FOR UPDATE`;
    const stored = await readStored(tx);
    if (versionOf(stored.denies) !== input.version) {
      throw new AppError(409, "Somebody else changed role access while you were working. Reload to see their changes.", { code: "ROLE_ACCESS_CHANGED" });
    }
    const made = changesBetween(stored.denies, denies);
    if (made.length === 0 && !stored.unreadable) return made;
    const value = Object.keys(denies).length > 0 ? (denies as Prisma.InputJsonObject) : Prisma.DbNull;
    await tx.globalNotificationSettings.update({ where: { id: SETTINGS_ID }, data: { roleModuleDenies: value, updatedById: actor.id } });
    await auditTx(tx, actor.id, "settings.role_access_changed", "GlobalNotificationSettings", SETTINGS_ID, { changes: made as unknown as Prisma.InputJsonArray });
    return made;
  });
  clearModuleRules();
  if (changes.length > 0) runInBackground(tellSuperAdmins(actor, changes), "role-access-notice");
  return getRoleAccess();
}
