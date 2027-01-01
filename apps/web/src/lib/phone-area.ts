/**
 * The subject a page is about, for the colours of the Classic look (classic-colours.css): time yellow, leave green, work coral, people
 * blue, money lilac, chat aqua, administration rose. PhoneTopbar puts it on <html> for the page, rows carry it for where they lead.
 */
export type PhoneArea = "home" | "time" | "leave" | "work" | "people" | "money" | "chat" | "admin";

const PAGES: Record<Exclude<PhoneArea, "home">, string[]> = {
  time: ["attendance", "timesheet", "history", "approvals", "my-approvals", "celebrations"],
  leave: ["attendance/leave", "benefits", "people/benefits", "my-goals", "goals", "whats-new"],
  work: ["tickets", "my-work", "projects", "sprints", "timeline", "changes", "portfolio", "requests", "workload", "blueprints", "requirements", "proposals", "my-assets", "people/assets", "people/checklists", "exit-work"],
  people: ["me", "profile", "people", "hiring", "my-interviews", "referrals", "team", "users", "training", "learning", "my-reviews"],
  money: ["my-pay", "my-salary", "my-tax", "expenses", "team-pay", "people/pay", "people/payroll", "people/salary", "reports", "people/reports", "people/dashboard", "dashboards", "insights", "intelligence"],
  chat: ["chat", "inbox", "ask-ai", "ai", "agents", "studio", "workflow-approvals", "hr-help", "people/cases", "announcements", "people/announcements", "surveys", "people/surveys", "help"],
  admin: ["settings", "audit", "ai-activity", "email-templates", "practice-update", "security-insights", "people/access-log", "people/retention", "people/policies", "people/document-types", "people/templates"]
};
/** The longest address first, so "attendance/leave" is asked before "attendance". */
const BY_PAGE = (Object.entries(PAGES) as [PhoneArea, string[]][]).flatMap(([area, pages]) => pages.map((page) => ({ area, page: `/app/${page}` }))).sort((a, b) => b.page.length - a.page.length);

/** Areas of Workspace settings that are about a subject of their own. The rest is administration. */
const SETTINGS: Record<string, PhoneArea> = {
  billing: "money", attendance: "time", reminders: "time", people: "people", "face-verification": "people", ticketing: "work", planning: "work", changes: "work", ai: "leave",
  emails: "chat", "mail-server": "chat", "email-intake": "chat", bcc: "chat", buddy: "chat", "chat-integrations": "chat"
};
export const settingsAreaColour = (tab: string | null | undefined): PhoneArea => SETTINGS[tab ?? ""] ?? "admin";

/** `to`: an address in the app, with or without what follows "?" or "#". */
export function areaOf(to: string): PhoneArea {
  const [path = "", search = ""] = (to.split("#")[0] ?? "").split("?");
  const found = BY_PAGE.find(({ page }) => path === page || path.startsWith(`${page}/`));
  if (!found) return "home";
  return found.page === "/app/settings" ? settingsAreaColour(new URLSearchParams(search).get("tab")) : found.area;
}
