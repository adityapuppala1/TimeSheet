/**
 * The short menu: which pages a person sees every day. Pure rules, chosen from the list the person may open (useVisibleNav) and
 * never beside it, so a page that is switched off or not allowed cannot appear and the next one on the role's list takes its place.
 */
import type { RoleName } from "@timesheet/shared";

/** How many daily pages, Home included. Pins and the current page come on top of these. */
export const DAILY_LIMIT = 8;

/** Each role's pages, most used first. Longer than the limit on purpose: what comes after it stands in for what is missing. */
export const DAILY_PAGES: Record<RoleName, string[]> = {
  EMPLOYEE: ["/app", "/app/my-approvals", "/app/attendance", "/app/timesheet", "/app/history", "/app/attendance/leave", "/app/tickets", "/app/my-work", "/app/chat", "/app/inbox", "/app/expenses", "/app/hr-help", "/app/my-pay", "/app/announcements"],
  MANAGER: ["/app", "/app/my-approvals", "/app/team", "/app/attendance", "/app/timesheet", "/app/attendance/leave", "/app/tickets", "/app/my-work", "/app/inbox", "/app/chat", "/app/approvals", "/app/attendance/team", "/app/history", "/app/workload"],
  TEAM_LEAD: ["/app", "/app/my-approvals", "/app/my-work", "/app/tickets", "/app/team", "/app/attendance", "/app/timesheet", "/app/attendance/leave", "/app/inbox", "/app/chat", "/app/sprints", "/app/history"],
  RECRUITER: ["/app", "/app/my-approvals", "/app/hiring", "/app/hiring/candidates", "/app/hiring/jobs", "/app/hiring/interviews", "/app/attendance", "/app/attendance/leave", "/app/my-interviews", "/app/hiring/offers", "/app/hiring/requisitions", "/app/timesheet", "/app/chat", "/app/inbox", "/app/history"],
  HR: ["/app", "/app/my-approvals", "/app/people", "/app/people/approvals", "/app/people/cases", "/app/people/dashboard", "/app/attendance", "/app/attendance/leave", "/app/people/onboarding", "/app/people/documents", "/app/attendance/team", "/app/hiring", "/app/chat", "/app/inbox", "/app/timesheet"],
  HR_ADMIN: ["/app", "/app/my-approvals", "/app/people/dashboard", "/app/people", "/app/people/approvals", "/app/settings", "/app/attendance", "/app/people/policies", "/app/attendance/leave", "/app/people/cases", "/app/people/reports", "/app/chat", "/app/inbox", "/app/timesheet"],
  ADMIN: ["/app", "/app/my-approvals", "/app/users", "/app/projects", "/app/tickets", "/app/reports", "/app/audit", "/app/attendance", "/app/timesheet", "/app/attendance/leave", "/app/team", "/app/inbox", "/app/chat", "/app/history"],
  SUPER_ADMIN: ["/app", "/app/my-approvals", "/app/users", "/app/people", "/app/settings", "/app/attendance", "/app/tickets", "/app/reports", "/app/projects", "/app/people/dashboard", "/app/timesheet", "/app/inbox", "/app/audit", "/app/history"]
};

interface Page {
  to: string;
}

/** The first entry for each address: "Reports" is in the menu twice, under People and under Hiring. */
function byAddress<T extends Page>(items: readonly T[]): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items) if (!map.has(item.to)) map.set(item.to, item);
  return map;
}

/** At most DAILY_LIMIT of the role's pages that the person may open. A role nobody knows gets an employee's. */
export function dailyPages<T extends Page>(role: string | undefined, items: readonly T[]): T[] {
  const open = byAddress(items);
  const wanted = DAILY_PAGES[role as RoleName] ?? DAILY_PAGES.EMPLOYEE;
  return wanted.flatMap((to) => open.get(to) ?? []).slice(0, DAILY_LIMIT);
}

/** The entry that the address belongs to: the one with the longest address in front of it. Home owns itself only. */
export function pageAt<T extends Page>(path: string, items: readonly T[]): T | null {
  const here = path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
  let best: T | null = null;
  for (const item of items) {
    const inside = here === item.to || (item.to !== "/app" && here.startsWith(`${item.to}/`));
    if (inside && item.to.length > (best?.to.length ?? 0)) best = item;
  }
  return best;
}

export interface ShortMenu<T> {
  daily: T[];
  /** In the order they were pinned, without the ones that are daily already. */
  pinned: T[];
  /** The page the person is on, when neither list has it. */
  here: T | null;
}

export function shortMenu<T extends Page>(role: string | undefined, items: readonly T[], pins: readonly string[], path: string): ShortMenu<T> {
  const open = byAddress(items);
  const daily = dailyPages(role, items);
  const shown = new Set(daily.map((item) => item.to));
  const pinned: T[] = [];
  for (const to of pins) {
    const item = open.get(to);
    if (!item || shown.has(to)) continue;
    shown.add(to);
    pinned.push(item);
  }
  const current = pageAt(path, items);
  return { daily, pinned, here: current && !shown.has(current.to) ? current : null };
}

export function togglePin(pins: readonly string[], to: string): string[] {
  return pins.includes(to) ? pins.filter((p) => p !== to) : [...pins, to];
}

/** What the browser had kept. Anything else than a list of addresses counts as none. */
export function parsePins(raw: string | null): string[] {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/** Pages whose name or group holds the words typed. */
export function findPages<T>(items: readonly T[], text: string, words: (item: T) => string): T[] {
  const wanted = text.trim().toLowerCase();
  return items.filter((item) => words(item).toLowerCase().includes(wanted));
}

/** Entries whose address is not among `known`, each address once. */
export function pagesBeside<T extends Page>(known: Iterable<string>, items: readonly T[]): T[] {
  const taken = new Set(known);
  return [...byAddress(items).values()].filter((item) => !taken.has(item.to));
}
