/**
 * WHAT: the parts the pages of the phone design are made of (docs/superpowers/plans/2026-12-31-phone-design.md): the dark head, the day bar,
 * lists of rows, figures, chips, notes, steps, and the bar with the main button.
 * WHEN: only inside a branch that usePhoneFrame() opened. Both looks use the same parts; colours come from looks.css and phone-kit.css.
 */
import { ChevronRight, type LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router";
import { areaOf, type PhoneArea } from "../../lib/phone-area";
import { cn } from "../../lib/utils";
import "../../phone-kit.css";

export type Tone = "main" | "good" | "warn" | "bad" | "info" | "plain";

/** The dark head of a page, up to the top bar and the edges of the screen. `title` is the page's heading. */
export function PhoneHero({ title, text, children }: Readonly<{ title: ReactNode; text?: ReactNode; children?: ReactNode }>) {
  return (
    <header className="phone-hero">
      <h1>{title}</h1>
      {text && <p className="phone-hero-text">{text}</p>}
      {children}
    </header>
  );
}

/** The head of a page without the dark ground. */
export function PhoneHead({ title, text, end }: Readonly<{ title: ReactNode; text?: ReactNode; end?: ReactNode }>) {
  return (
    <header className="phone-head">
      <div className="min-w-0 flex-1">
        <h1>{title}</h1>
        {text && <p>{text}</p>}
      </div>
      {end}
    </header>
  );
}

export function PhoneSection({ title, end, children, className }: Readonly<{ title?: ReactNode; /** A link or a count beside the title. */ end?: ReactNode; children: ReactNode; className?: string }>) {
  return (
    <section className={cn("phone-section", className)}>
      {title && (
        <div className="phone-section-head">
          <h2>{title}</h2>
          {end}
        </div>
      )}
      {children}
    </section>
  );
}

/** The link beside a section's title. Its area to press is 44px high. */
export function SectionLink({ to, children }: Readonly<{ to: string; children: ReactNode }>) {
  return (
    <Link to={to} className="phone-more focus-ring">
      {children}
    </Link>
  );
}

export function PhoneList({ children, label }: Readonly<{ children: ReactNode; label?: string }>) {
  return (
    <ul className="phone-list" aria-label={label}>
      {children}
    </ul>
  );
}

interface RowProps {
  /** The subject of the row, for its colour in Classic. A row that leads somewhere has that page's. */
  area?: PhoneArea;
  icon?: LucideIcon;
  /** In place of the icon: a face, a mark. */
  mark?: ReactNode;
  tone?: Tone;
  title: ReactNode;
  text?: ReactNode;
  end?: ReactNode;
  /** Where it leads, or what it does. With neither it only tells something. */
  to?: string;
  onClick?: () => void;
  disabled?: boolean;
}

/** One line of a PhoneList. A control in `end` must not be put in a row that is itself a link or a button. */
export function PhoneItem({ area, icon: Icon, mark, tone = "main", title, text, end, to, onClick, disabled }: Readonly<RowProps>) {
  const inside = (
    <>
      {mark ?? (Icon && <span className="phone-tile" data-tone={tone} data-area={area ?? (to && areaOf(to))}><Icon aria-hidden="true" /></span>)}
      <span className="min-w-0 flex-1">
        <span className="phone-item-title">{title}</span>
        {text && <span className="phone-item-text">{text}</span>}
      </span>
      {end && <span className="phone-item-end">{end}</span>}
      {(to || onClick) && <ChevronRight aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />}
    </>
  );
  if (to) return <li><Link to={to} className="phone-item focus-ring">{inside}</Link></li>;
  if (onClick) return <li><button type="button" onClick={onClick} disabled={disabled} className="phone-item focus-ring">{inside}</button></li>;
  return <li className="phone-item">{inside}</li>;
}

export function Pill({ tone = "plain", icon: Icon, children }: Readonly<{ tone?: Tone; icon?: LucideIcon; children: ReactNode }>) {
  return (
    <span className="phone-pill" data-tone={tone}>
      {Icon && <Icon aria-hidden="true" />}
      {children}
    </span>
  );
}

/** Two to four numbers side by side. */
export function Figures({ of }: Readonly<{ of: { value: ReactNode; label: string; to?: string; hint?: string }[] }>) {
  return (
    <dl className="phone-figures">
      {of.map((f) => (
        <div key={f.label}>
          <dt>{f.to ? <Link to={f.to} className="focus-ring">{f.label}</Link> : f.label}</dt>
          <dd>{f.value}</dd>
          {f.hint && <dd className="phone-figure-hint">{f.hint}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** A choice of one, in a row that is pushed sideways when it is too long. */
export function Chips<T extends string>({ label, value, onChange, options }: Readonly<{ label: string; value: T; onChange: (value: T) => void; options: { value: T; label: string; count?: number }[] }>) {
  return (
    <div role="group" aria-label={label} className="phone-chips" data-no-pull>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)} className="focus-ring">
          {o.label}
          {o.count ? <span className="tabular-nums">{o.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Something to know, with at most one thing to do about it. */
export function Note({ tone = "info", icon: Icon, action, children }: Readonly<{ tone?: Tone; icon?: LucideIcon; action?: ReactNode; children: ReactNode }>) {
  return (
    <div className="phone-note" data-tone={tone}>
      {Icon && <Icon aria-hidden="true" />}
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

/** What has happened and what comes next, from top to bottom. */
export function Steps({ of }: Readonly<{ of: { title: ReactNode; text?: ReactNode; state: "done" | "now" | "next" }[] }>) {
  return (
    <ol className="phone-steps">
      {of.map((s, i) => (
        <li key={i} data-state={s.state} aria-current={s.state === "now" ? "step" : undefined}>
          <span className="phone-item-title">{s.title}</span>
          {s.text && <span className="phone-item-text">{s.text}</span>}
        </li>
      ))}
    </ol>
  );
}

/** The page's main button, always at hand above the menu. "Create" steps aside while it is there. */
export function PhoneFoot({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="phone-foot">{children}</div>;
}

export interface DayPart {
  /** Minutes after midnight. */
  from: number;
  to: number;
  kind: "work" | "break";
}
const hour = (minute: number) => `${String(Math.floor(minute / 60) % 24).padStart(2, "0")}:00`;

/** The hours the bar shows: two before and after the shift at most, whole hours, everything that happened, and now. */
export function dayWindow(shift: { from: number; to: number } | null, parts: readonly DayPart[], now: number): { from: number; to: number } {
  const all = [shift?.from ?? 9 * 60, shift?.to ?? 18 * 60, now, ...parts.flatMap((p) => [p.from, p.to])];
  const from = Math.max(0, Math.floor((Math.min(...all) - 30) / 60) * 60);
  return { from, to: Math.max(from + 60, Math.ceil((Math.max(...all) + 30) / 60) * 60) };
}

/** The working day as a bar: the shift is its frame, what was worked is filled, and "now" stands on it. `label` says the same in words. */
export function DayBar({ shift, parts, now, label }: Readonly<{ shift: { from: number; to: number } | null; parts: readonly DayPart[]; now: number; label: string }>) {
  const { from, to } = dayWindow(shift, parts, now);
  const at = (minute: number) => ((minute - from) / (to - from)) * 100;
  const span = (a: number, b: number): CSSProperties => ({ left: `${at(a)}%`, width: `${Math.max(0.6, at(b) - at(a))}%` });
  const marks = [0, 1, 2, 3].map((i) => Math.round((from + ((to - from) * i) / 3) / 60) * 60);
  return (
    <div className="phone-day" role="img" aria-label={label}>
      <div className="phone-day-band" style={{ ["--hours" as string]: (to - from) / 60 }}>
        {shift && <i className="phone-day-shift" style={span(shift.from, shift.to)} />}
        {parts.map((p) => <i key={`${p.kind}${p.from}`} className={`phone-day-${p.kind}`} style={span(p.from, p.to)} />)}
      </div>
      <i className="phone-day-now" style={{ left: `${at(now)}%` }} />
      {[...new Set(marks)].map((m) => <span key={m} style={{ left: `${at(m)}%`, translate: `${-at(m)}% 0` }}>{hour(m)}</span>)}
    </div>
  );
}
