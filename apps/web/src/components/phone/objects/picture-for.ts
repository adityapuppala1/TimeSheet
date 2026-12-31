/** Which drawing an empty place gets, read from what the caller already says: its icon, and its title where filters hide everything. */
import {
  AtSign, BadgeCheck, Calendar, CalendarCheck, CalendarClock, CalendarDays, CalendarRange, CheckCheck, CheckCircle2, Clock, CloudOff, Filter, FilterX, Home,
  Mails, MailOpen, MessageSquare, MessageSquareWarning, MessagesSquare, Plane, ScrollText, Search, SearchX, ShieldCheck, Sparkles, Star, ThumbsUp, Timer, UserCheck, WifiOff,
  type LucideIcon
} from "lucide-react";
import type { ObjectKind } from "./PhoneObject";

export type Picture = "calendar" | "done" | "stack" | "search" | "messages" | "offline" | ObjectKind;

const BY_ICON: ReadonlyArray<readonly [Picture, readonly LucideIcon[]]> = [
  ["search", [Search, SearchX, Filter, FilterX]],
  ["calendar", [Calendar, CalendarCheck, CalendarClock, CalendarDays, CalendarRange, Plane, Home]],
  ["done", [CheckCircle2, CheckCheck, UserCheck, BadgeCheck, ThumbsUp]],
  ["messages", [MessageSquare, MessagesSquare, MessageSquareWarning, Mails, MailOpen, AtSign]],
  ["offline", [WifiOff, CloudOff]],
  ["shield", [ShieldCheck, ScrollText]],
  ["clock", [Clock, Timer]],
  ["cup", [Star, Sparkles]]
];

export function pictureFor(icon: LucideIcon, title: string): Picture {
  if (/\bmatch(es)?\b|\bfilters?\b/i.test(title)) return "search";
  return BY_ICON.find(([, icons]) => icons.includes(icon))?.[0] ?? "stack";
}
