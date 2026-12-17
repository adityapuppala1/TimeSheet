/**
 * Ask AI's "about me" reads (round C): the asker's own holiday calendar and notification bell.
 *
 * READS ONLY, and SELF ONLY: neither tool takes a "who" argument — both run on ctx.req.user.id.
 *   - my_holidays      → getMyHolidays, the service behind GET /attendance/me/holidays, behind the
 *                        same assertAttendanceOn gate;
 *   - my_notifications → the bell's own predicate (shownInBell, notification.controller.ts):
 *                        title, kind and date only — NEVER the body, which can quote an email —
 *                        and never an hr.* notice (HRMS plan 3b D18: Ask AI gets no HR data in v1).
 */
import { prisma } from "../config/prisma.js";
import { clip } from "./ai-chat-clip.js";
import { gated, isRefused } from "./ai-chat-people-tools.js";
import type { AiChatTool } from "./ai-chat-tools.js";
import { assertAttendanceOn, getMyHolidays } from "./attendance-punch.service.js";
import { shownInBell } from "./inbox.service.js";
import { userClock } from "./user-clock.service.js";

const NL = "\n";
/** Plan 3b D18: no hr.* notification reaches the model. `category` is nullable and NOT(LIKE) drops NULL rows, so uncategorised
 *  notices are kept explicitly. */
const NOT_HR_NOTIFICATION = { OR: [{ category: null }, { NOT: { category: { startsWith: "hr." } } }] };
const DAY_MS = 86_400_000;

/** Pure: the window my_holidays reads. A year → that calendar year; otherwise today + 365 days. */
export function holidayRange(args: Record<string, unknown>, today: string): { from: string; to: string; upcoming: boolean } | string {
  const raw = args.year;
  if (raw !== undefined && raw !== null && raw !== "") {
    const year = Number(raw);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return "Invalid year — use a four-digit year like 2027.";
    return { from: `${year}-01-01`, to: `${year}-12-31`, upcoming: false };
  }
  return { from: today, to: new Date(Date.parse(`${today}T00:00:00Z`) + 365 * DAY_MS).toISOString().slice(0, 10), upcoming: true };
}

function optionalLabel(h: { isOptional: boolean; optedIn: boolean }): string {
  if (!h.isOptional) return "";
  return h.optedIn ? " (optional, you opted in)" : " (optional, not taken)";
}

export const AI_CHAT_SELF_TOOLS: ReadonlyArray<AiChatTool> = [
  {
    name: "my_holidays",
    group: "Attendance",
    description:
      "The asking person's OWN holiday calendar: upcoming holidays (default: the next 12 months, the first one marked NEXT) or one calendar year, with optional holidays and whether they opted in. The tool for 'when is the next holiday', 'holidays this year', 'my optional holidays'.",
    args: '{ "year"?: number }',
    run: async (args, ctx) => {
      const today = (await userClock(ctx.req.user.id)).today.toISOString().slice(0, 10);
      const range = holidayRange(args, today);
      if (typeof range === "string") return range;
      const on = await gated(assertAttendanceOn);
      if (isRefused(on)) return `Holidays are not available: ${on.refused}`;
      const h = await getMyHolidays(ctx.req.user.id, range.from, range.to);
      if (!h.calendar) return "No holiday calendar applies to you yet. An admin sets one up under Attendance → Holidays.";
      if (h.holidays.length === 0) return `No holidays in ${h.calendar.name} from ${range.from} to ${range.to}.`;
      const next = h.holidays.find((x) => x.date >= today && (!x.isOptional || x.optedIn));
      const cap = h.maxOptionalPerYear === null ? "" : `${NL}Optional holidays allowed per year: ${h.maxOptionalPerYear}; taken: ${JSON.stringify(h.optionalTakenByYear)}`;
      return clip(
        `${h.calendar.name}, ${range.from} to ${range.to}${range.upcoming ? " (upcoming)" : ""}:${NL}` +
          h.holidays
            .map((x) => {
              const kind = optionalLabel(x);
              return `${x.date} ${x.name}${kind}${x === next ? " ← NEXT" : ""}`;
            })
            .join(NL) +
          cap
      );
    }
  },
  {
    name: "my_notifications",
    group: "Inbox",
    description:
      "The asking person's OWN notification bell: the latest notifications (title, kind, date, read or unread) and the unread count — never the message body. The tool for 'any new notifications', 'what did I miss', 'my unread notifications'.",
    args: '{ "unreadOnly"?: boolean }',
    run: async (args, ctx) => {
      const visible = { AND: [shownInBell(ctx.req.user.id, new Date()), NOT_HR_NOTIFICATION] };
      const unreadOnly = args.unreadOnly === true || args.unreadOnly === "true";
      const [rows, unread] = await Promise.all([
        prisma.notification.findMany({
          where: unreadOnly ? { ...visible, readAt: null } : visible,
          // Title, kind and date only. `body` can quote an email; it is never selected.
          select: { title: true, category: true, createdAt: true, readAt: true },
          orderBy: [{ createdAt: "desc" }, { id: "asc" }],
          take: 20
        }),
        prisma.notification.count({ where: { ...visible, readAt: null } })
      ]);
      if (rows.length === 0) return unreadOnly ? "You have no unread notifications." : "Your notification bell is empty.";
      return clip(
        `Unread: ${unread}. Latest ${rows.length}${unreadOnly ? " unread" : ""}:${NL}` +
          rows.map((n) => `${n.createdAt.toISOString().slice(0, 10)} · ${n.category ?? "general"} · ${n.title}${n.readAt ? "" : " · UNREAD"}`).join(NL)
      );
    }
  }
];
