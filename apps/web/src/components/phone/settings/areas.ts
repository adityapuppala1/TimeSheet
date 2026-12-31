/** The areas of Workspace settings as the phone lists them: one row for each tab of the page. */
import {
  AlarmClock, BellRing, Bot, CalendarCheck, Code2, CreditCard, GanttChart, GitPullRequestArrow, HardDrive, Inbox, KeyRound, LogIn, Mail,
  MessageCircle, MessagesSquare, Palette, PlugZap, ScanFace, Server, ShieldAlert, Sparkles, TicketCheck, Users, Wrench, type LucideIcon
} from "lucide-react";

export interface SettingsArea {
  value: string;
  name: string;
  text: string;
  icon: LucideIcon;
}

const area = (value: string, name: string, text: string, icon: LucideIcon): SettingsArea => ({ value, name, text, icon });

export const SETTINGS_GROUPS: { name: string; areas: SettingsArea[] }[] = [
  {
    name: "Workspace",
    areas: [
      area("branding", "Branding", "Name, logo, colours and the phone design", Palette),
      area("access", "Roles & access", "Which modules each role can use", KeyRound),
      area("billing", "Billing", "Plan, seats and payment", CreditCard)
    ]
  },
  {
    name: "Time and people",
    areas: [
      area("attendance", "Attendance & Leave", "Punching, shifts, leave and payroll month", CalendarCheck),
      area("people", "People (HR)", "Records, documents, hiring and policies", Users),
      area("face-verification", "Face verification", "Identity checks and their log", ScanFace),
      area("reminders", "Reminders & schedule", "When people are reminded to log time", AlarmClock),
      area("bcc", "BCC & forms", "Copies of email and timesheet rules", Mail)
    ]
  },
  {
    name: "Work",
    areas: [
      area("ticketing", "Ticketing", "Response times, types, labels and rules", TicketCheck),
      area("planning", "Planning", "Timeline, sprints and goals", GanttChart),
      area("changes", "Change management", "Approvals, risk and freeze periods", GitPullRequestArrow),
      area("ai", "AI", "Providers, features, budget and agents", Sparkles)
    ]
  },
  {
    name: "Messages",
    areas: [
      area("emails", "Email channels", "Which roles receive which emails", BellRing),
      area("mail-server", "Mail server", "The server that sends email", Server),
      area("email-intake", "Email intake", "Tickets made from incoming email", Inbox),
      area("buddy", "Buddy Chat", "Chat between people, and its limits", MessageCircle),
      area("chat-integrations", "Chat integrations", "Slack, Teams and Telegram", MessagesSquare)
    ]
  },
  {
    name: "Security and connections",
    areas: [
      area("sso", "Single sign-on", "Google, Microsoft, SAML, LDAP and domains", LogIn),
      area("security-devops", "Security & DevOps", "Scanners, findings and code hosts", ShieldAlert),
      area("integrations", "Integrations", "Services connected to this workspace", PlugZap),
      area("public-api", "Public API", "Keys for other systems", Code2),
      area("mcp", "MCP server", "Access for AI assistants", Bot),
      area("maintenance", "Maintenance", "Database care, backups and notices", Wrench),
      area("storage", "Storage & logs", "Where files and logs are kept", HardDrive)
    ]
  }
];

export const areaName = (value: string): string => SETTINGS_GROUPS.flatMap((g) => g.areas).find((a) => a.value === value)?.name ?? value;
