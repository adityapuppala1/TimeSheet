/**
 * WHAT: what the signed-in person's ACTIVE role has lost ("Roles & access", or the plan), as the server says it in
 * `deniedModules`. Menus, pages, tabs, tiles and popups ask here so they agree with each other.
 * `closedModules` is the other half: what the WORKSPACE has switched off, for everybody. It closes menus, pages and palette
 * entries only (pageAllowed, moduleOpen). Super admins keep them, because they are the ones who switch things on.
 * WHY so small: the rules themselves live in @timesheet/shared (the server's guard reads the same ones). The server
 * refuses a lost module whatever the browser shows; this only keeps closed doors off the screen.
 * With an empty list every answer is "yes", so a workspace that never opens the tab sees no change.
 */
import { accessEntry, isPageOpen, matchAccessPage, type AccessSwitch } from "@timesheet/shared";
import { useAuthStore } from "../store/auth";

export interface AccessViewer {
  role?: string;
  deniedModules?: readonly string[];
  planModules?: readonly string[];
  closedModules?: readonly string[];
}

/** Old records stay readable after these are switched off, and their menus already follow their own rule. */
const hasOwnRule = (name: AccessSwitch) => name.startsWith("hr") || name === "probation" || name === "wfh" || name === "kiosk";
function closedFor(user: AccessViewer | null | undefined): string[] {
  if (!user?.closedModules?.length || user.role === "SUPER_ADMIN") return [];
  return user.closedModules.filter((key) => !accessEntry(key)?.switches.some(hasOwnRule));
}

/** The record of what AI did belongs to the agents, and stays readable when the workspace has switched AI off. */
const isHistory = (link: string) => /^\/app\/ai-activity(?:[/?#]|$)/.test(link);

export function moduleAllowed(user: AccessViewer | null | undefined, key: string): boolean {
  return !user?.deniedModules?.includes(key);
}

/** The module is there for this person AND the workspace has it switched on. */
export function moduleOpen(user: AccessViewer | null | undefined, key: string): boolean {
  return moduleAllowed(user, key) && !closedFor(user).includes(key);
}

export function pageAllowed(user: AccessViewer | null | undefined, link: string): boolean {
  const off = [...(user?.deniedModules ?? []), ...(isHistory(link) ? [] : closedFor(user))];
  if (!user || off.length === 0) return true;
  const denied = new Map(off.map((key) => [key, null]));
  // The roster is a tab of the attendance page with no address of its own, so it can stay when punch-in is off.
  if (/^\/app\/attendance\?(?:.*&)?tab=roster/.test(link) && moduleOpen(user, "attendance.roster")) return true;
  return isPageOpen(link, denied, user.role ?? "");
}

export type PageClosedBy = "role" | "plan" | "workspace";
/** Why a page is closed, for the page that says so. The plan first: nobody in the workspace can change that. */
export function pageClosedBy(user: AccessViewer | null | undefined, link: string): PageClosedBy {
  const owners = matchAccessPage(link)?.owners ?? [];
  if (owners.length > 0 && owners.every((key) => user?.planModules?.includes(key))) return "plan";
  return pageAllowed({ ...user, closedModules: [] }, link) ? "workspace" : "role";
}

/** Whether the module (or sub-module) is still there for the signed-in person. */
export function useModuleAllowed(key: string): boolean {
  return useAuthStore((s) => moduleAllowed(s.user, key));
}

/** The same, and switched on for the workspace. */
export function useModuleOpen(key: string): boolean {
  return useAuthStore((s) => moduleOpen(s.user, key));
}
