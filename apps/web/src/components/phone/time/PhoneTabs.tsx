/** The views of a page (My attendance, Team, Leave …) as a row of links under the head, pushed sideways when too long. */
import { Link } from "react-router";
import "./time.css";

export function PhoneTabs({ label, tabs }: Readonly<{ label: string; tabs: { to: string; label: string; current: boolean }[] }>) {
  if (tabs.length < 2) return null;
  return (
    <nav aria-label={label} className="phone-chips pt-tabs" data-no-pull>
      {tabs.map((t) => (
        <Link key={t.to} to={t.to} aria-current={t.current ? "page" : undefined} className="focus-ring">
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
