/**
 * The five places at the bottom of a phone, by role, and what "Create" offers. Both are chosen from the sidebar's own list of what the
 * person may open (useVisibleNav), so they can never show a page the sidebar hides.
 */
import type { RoleName } from "@timesheet/shared";
import { BriefcaseBusiness, CalendarPlus, CheckCheck, CircleUserRound, Clock, Contact, Fingerprint, Home, Inbox, ListTodo, MessageSquareText, Receipt, ScanLine, Settings, TicketPlus, Timer, Users2, type LucideIcon } from "lucide-react";

interface Place {
  label: string;
  icon: LucideIcon;
  /** The first of these that the person may open is where it leads. */
  to: string[];
  /** Pages that belong to this place as well. */
  also?: string[];
}

const PLACES = {
  home: { label: "Home", icon: Home, to: ["/app"] },
  time: { label: "Time", icon: Clock, to: ["/app/attendance", "/app/timesheet", "/app/attendance/leave"], also: ["/app/history"] },
  work: { label: "Work", icon: ListTodo, to: ["/app/my-work", "/app/tickets"], also: ["/app/sprints", "/app/timeline", "/app/changes"] },
  chat: { label: "Chat", icon: MessageSquareText, to: ["/app/chat"] },
  team: { label: "Team", icon: Users2, to: ["/app/team", "/app/attendance/team"], also: ["/app/my-approvals", "/app/approvals", "/app/workload"] },
  people: { label: "People", icon: Contact, to: ["/app/people", "/app/people/dashboard"] },
  requests: { label: "Requests", icon: Inbox, to: ["/app/people/approvals", "/app/people/cases", "/app/my-approvals"] },
  hiring: { label: "Hiring", icon: BriefcaseBusiness, to: ["/app/hiring", "/app/hiring/jobs", "/app/hiring/requisitions"], also: ["/app/my-interviews"] },
  admin: { label: "Admin", icon: Settings, to: ["/app/settings", "/app/users"], also: ["/app/projects", "/app/audit"] },
  inbox: { label: "Inbox", icon: Inbox, to: ["/app/inbox"] }
} satisfies Record<string, Place>;
type PlaceName = keyof typeof PLACES;

const MENU: Record<RoleName, PlaceName[]> = {
  EMPLOYEE: ["home", "time", "work", "chat"],
  MANAGER: ["home", "team", "work", "chat"],
  TEAM_LEAD: ["home", "team", "work", "chat"],
  RECRUITER: ["home", "hiring", "time", "chat"],
  HR: ["home", "people", "requests", "chat"],
  HR_ADMIN: ["home", "people", "requests", "chat"],
  ADMIN: ["home", "admin", "people", "chat"],
  SUPER_ADMIN: ["home", "admin", "people", "chat"]
};
/** When one of the four is switched off or not allowed, the first of these that is left takes its place. */
const NEXT: PlaceName[] = ["time", "work", "team", "requests", "inbox"];

export interface PhoneTab {
  label: string;
  icon: LucideIcon;
  to: string;
  owns: string[];
}
export const ME: PhoneTab = { label: "Me", icon: CircleUserRound, to: "/app/me", owns: ["/app/me", "/app/pages", "/app/profile"] };

/** `open`: the addresses of the sidebar's entries for this person. */
export function phoneTabs(role: string | undefined, open: ReadonlySet<string>): PhoneTab[] {
  const tabs: PhoneTab[] = [];
  for (const name of [...(MENU[role as RoleName] ?? MENU.EMPLOYEE), ...NEXT]) {
    const place: Place = PLACES[name];
    const to = place.to.find((page) => open.has(page));
    if (!to || tabs.length === 4 || tabs.some((t) => t.to === to || t.label === place.label)) continue;
    tabs.push({ label: place.label, icon: place.icon, to, owns: [...place.to, ...(place.also ?? [])] });
  }
  return [...tabs, ME];
}

/** Without the slash that an address may end with. */
export function barePath(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}

/** The tab that the page belongs to: the one with the longest address in front of it. Home owns itself only. */
export function activeTab(tabs: PhoneTab[], path: string): PhoneTab | null {
  const here = barePath(path);
  let best: PhoneTab | null = null;
  let length = 0;
  for (const tab of tabs) {
    for (const page of tab.owns) {
      const inside = here === page || (page !== "/app" && here.startsWith(`${page}/`));
      if (inside && page.length > length) {
        best = tab;
        length = page.length;
      }
    }
  }
  return best;
}

export interface CreateItem {
  label: string;
  icon: LucideIcon;
  to: string;
}
/** `page`: the sidebar entry that has to be there. */
const CREATE: (CreateItem & { page: string })[] = [
  { label: "Punch in or out", icon: Fingerprint, to: "/app/attendance", page: "/app/attendance" },
  { label: "Log time", icon: Timer, to: "/app/timesheet", page: "/app/timesheet" },
  { label: "Request leave", icon: CalendarPlus, to: "/app/attendance/leave?new=1", page: "/app/attendance/leave" },
  { label: "New ticket", icon: TicketPlus, to: "/app/tickets?new=1", page: "/app/tickets" },
  { label: "Claim an expense", icon: Receipt, to: "/app/expenses/new", page: "/app/expenses" },
  { label: "Scan a receipt", icon: ScanLine, to: "/app/expenses/new?scan=1", page: "/app/expenses" },
  { label: "Write a message", icon: MessageSquareText, to: "/app/chat", page: "/app/chat" },
  { label: "Decide approvals", icon: CheckCheck, to: "/app/my-approvals", page: "/app/my-approvals" }
];
export const createItems = (open: ReadonlySet<string>): CreateItem[] => CREATE.filter((item) => open.has(item.page));
