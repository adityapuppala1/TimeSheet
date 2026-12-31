/**
 * WHAT: the good-news moments of the phone design. A component of that design hands over what it has loaded; when something in it has just
 * become good news, one of the 3D objects acts it out for a moment and goes. Nothing waits for it, it takes no taps, and it shows no amount.
 * Give `items` only once the list is loaded: an empty list is remembered too.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useAuthStore } from "../../../store/auth";
import type { ObjectKind } from "./PhoneObject";
import { seeNews, type NewsItem, type NewsRule } from "./news";
import { quietLazy } from "./quiet-lazy";
import "./objects.css";

export type NewsKind = "leave" | "payslip" | "ticket" | "week" | "anniversary";

const MOMENTS: Readonly<Record<NewsKind, { object: ObjectKind; rule: NewsRule; title: string; text: string }>> = {
  leave: { object: "bag", rule: "change", title: "Leave approved", text: "Your time off is booked." },
  payslip: { object: "coin", rule: "arrival", title: "Payslip ready", text: "A new month is here." },
  ticket: { object: "tick", rule: "change", title: "Ticket closed", text: "That one is done." },
  week: { object: "cal", rule: "change", title: "Week sent", text: "It is with your approver." },
  anniversary: { object: "cup", rule: "day", title: "Happy work anniversary", text: "Thank you for being here." }
};

const STAYS_MS = 2800;

const PhoneObject = quietLazy<{ kind: ObjectKind; size?: number }>(() => import("./PhoneObject").then((m) => m.PhoneObject));

export function GoodNews({ kind, items }: Readonly<{ kind: NewsKind; items: readonly NewsItem[] }>) {
  const userId = useAuthStore((s) => s.user?.id);
  const [shown, setShown] = useState(false);
  // The list is a new array on every render; its content is what matters.
  const content = JSON.stringify(items);

  useEffect(() => {
    if (userId && seeNews(`timesphere.phone.news.${userId}.${kind}`, JSON.parse(content) as NewsItem[], MOMENTS[kind].rule)) setShown(true);
  }, [userId, kind, content]);

  useEffect(() => {
    if (!shown) return;
    const timer = window.setTimeout(() => setShown(false), STAYS_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  if (!shown) return null;
  const { object, title, text } = MOMENTS[kind];
  return createPortal(
    <div className="po-news" data-kind={kind} role="status">
      <PhoneObject kind={object} size={76} />
      <span>
        <b>{title}</b>
        <small>{text}</small>
      </span>
    </div>,
    document.body
  );
}
