/**
 * WHAT: the "Everything that touches a working hour." section (`#modules`): a role switcher above a
 * bento of seven tiles, each with one small working widget.
 *
 *   Timesheets - hover (or focus) a day on the chart.   Attendance - press the count to fan out the pins.
 *   People - move the pointer over the ID card.         Tickets - one card moves lane to lane.
 *   AI teammates - the router hands work to an agent.   Insights - the line draws itself.
 *   Payroll - a real screenshot.
 *
 * COPY. The tile headings and sentences are NOT typed here: `Landing.tsx` passes them in, taken from
 * its own `FEATURES` entries (first sentence of the body, the entry's title, and the tier badge from
 * `lowestTierFor`, which reads PLAN_TIER_LIMITS). Only the payroll tile has no matching entry; its
 * copy restates `FEATURES["People (HR), opt-in and plan-tiered"]` (the payroll hand-off file, "No
 * salary is ever calculated") and the month lock in packages/shared/src/hrms-payroll.ts (LOCKED).
 *
 * THE ROLE LINES are claims, so each is backed by shipped code (docs/MARKETING_PAGES.md). The backing
 * is written next to each line in `ROLES` below. The names in the widgets (people, tickets, hours,
 * the office) are made-up and say "demo".
 *
 * COST. Every widget is static markup plus a CSS transition/animation on transform or opacity. The
 * only timers (the lifecycle steps, the AI relay) run while the section is on screen and motion is
 * allowed; the whole section carries `data-paused` for the shared CSS pause rule.
 */
import { PLAN_TIER_LIMITS, type PlanTier } from "@timesheet/shared";
import { BarChart3, Bot, Check, Clock, MapPin, Route, Ticket, UsersRound, Wallet, type LucideIcon } from "lucide-react";
import { pillFor, type CapabilityGate } from "./tier-gates";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { usePrefersReducedMotion } from "../../../lib/use-motion";
import { cn } from "../../../lib/utils";
import { Reveal } from "../Reveal";
import { ScreenshotFrame } from "../ScreenshotFrame";
import { useOnScreen } from "./use-onscreen";
import "./landing.css";
import { SectionHead } from "./SectionHead";

export type ModuleId = "timesheets" | "attendance" | "people" | "tickets" | "ai" | "insights" | "payroll";

/** What Landing.tsx hands over for each tile, derived from its FEATURES. `tier` is "Team plan and up" etc. */
export interface ModuleCopy {
  title: string;
  body: string;
  tier?: string;
}

/** Tile order is the grid order. `acc` picks `landing-acc-N` (a categorical accent token). */
const TILES: Array<{ id: ModuleId; kick: string; icon: LucideIcon; acc: number; span: string }> = [
  { id: "timesheets", kick: "Timesheets", icon: Clock, acc: 1, span: "lg:col-span-4" },
  { id: "attendance", kick: "Attendance", icon: MapPin, acc: 2, span: "lg:col-span-2" },
  { id: "people", kick: "People (HR)", icon: UsersRound, acc: 3, span: "lg:col-span-2" },
  { id: "tickets", kick: "Tickets & projects", icon: Ticket, acc: 4, span: "lg:col-span-2" },
  { id: "ai", kick: "AI teammates", icon: Bot, acc: 5, span: "lg:col-span-2" },
  { id: "insights", kick: "Insights & goals", icon: BarChart3, acc: 6, span: "lg:col-span-3" },
  { id: "payroll", kick: "Payroll hand-off", icon: Wallet, acc: 1, span: "lg:col-span-3" }
];

/**
 * One entry per role. `tiles` are the tiles that role uses (they stay lit; the rest dim). Each line
 * names the code that backs it.
 */
/** Cheapest plan with the goals module on, read from PLAN_TIER_LIMITS (same rule as Landing's `lowestTierFor`). */
const GOALS_TIER = (["STARTER", "TEAM", "ENTERPRISE"] as PlanTier[]).find((t) => PLAN_TIER_LIMITS[t].goalsEnabled) ?? "ENTERPRISE";
const GOALS_PLAN = `${GOALS_TIER.charAt(0)}${GOALS_TIER.slice(1).toLowerCase()}`;

const ROLES: Array<{ id: string; label: string; tiles: ModuleId[]; lines: string[] }> = [
  {
    id: "all",
    label: "Everyone",
    tiles: [],
    lines: ["Pick a role to see the parts of TimeSphere that person uses every day."]
  },
  {
    id: "employee",
    label: "Employee",
    tiles: ["timesheets", "attendance"],
    lines: [
      // FEATURES "Attendance, holidays and missed-day reasons": punches from the web, and a rotating QR on a kiosk "lets people punch in from their own phone".
      "Clock in from the web, or from your own phone at a kiosk QR code where your admin has switched the kiosk on",
      // FEATURES "Smart timesheets" / TOUR "Logging time that fights back": overlap detection, daily-cap warnings.
      "Log hours against tickets, with overlap and daily-cap checks as you type",
      // FEATURES attendance: "Holiday calendars adjust expected hours"; the Me view of attendance.
      "See holidays and your own attendance"
    ]
  },
  {
    id: "manager",
    label: "Manager",
    tiles: ["timesheets", "tickets", "insights"],
    lines: [
      // FEATURES "SLA + escalations": approval SLAs for timesheets; "Breaches escalate up the reporting line".
      "Approve the week, with SLA timers that escalate up the reporting line",
      // FEATURES "Insights dashboard": "estimate-vs-actual".
      "Compare estimates with approved hours",
      // FEATURES "Insights dashboard": velocity, cycle-time distribution, workload heatmaps.
      "Velocity, workload and cycle time from the same rows"
    ]
  },
  {
    id: "hr",
    label: "HR",
    tiles: ["attendance", "people", "payroll"],
    lines: [
      // FEATURES "People (HR)": pre-joiner checklists, probation reviews, exits with notice rules.
      "One record from pre-joining to exit",
      // FEATURES attendance (late-mark proposals) and "Leave you can approve, count and audit".
      "Attendance, late marks and leave in one place",
      // packages/shared/src/hrms-payroll.ts: month states OPEN, LOCK_REQUESTED, LOCKED, REOPEN_REQUESTED.
      "A payroll hand-off file, with a lock on closed months"
    ]
  },
  {
    id: "admin",
    label: "Admin",
    tiles: ["ai", "insights"],
    lines: [
      // Landing AI_GUARDRAILS "A budget cap that actually stops spend" + "Bring your own key, any provider".
      "AI runs on your own key, with a budget cap that stops spend",
      // FEATURES "AI teammates...": "Every run shows what it was allowed to do, what it did, and what it cost".
      "Named AI teammates, with every run on the record",
      // FEATURES "Goals that measure themselves" and "Insights dashboard" (SLA compliance).
      `Goals that report their own progress (${GOALS_PLAN} plan and up), and SLA compliance`
    ]
  },
  {
    id: "developer",
    label: "Developer",
    tiles: ["tickets", "ai"],
    lines: [
      // marketing/connectors.ts: GitHub Actions, GitLab CI, Jenkins "CI test runs and security findings, ingested".
      "Your CI posts test runs and security findings to the workspace",
      // marketing/connectors.ts: "Model Context Protocol - This workspace, exposed as tools to an AI assistant".
      "Your AI assistant connects over the Model Context Protocol",
      // FEATURES "Smart timesheets": a searchable ticket picker; "Jira-style ticketing".
      "Tickets and boards tied to the hours spent on them"
    ]
  }
];

/* ------------------------------------------------------------------ widgets */

const WEEK = [
  { day: "Mon", h: 8 },
  { day: "Tue", h: 10 },
  { day: "Wed", h: 5.5 },
  { day: "Thu", h: 9 },
  { day: "Fri", h: 6 }
];
/** The tallest day; bar heights are a share of it. The five days sum to the 38.5 h the tile reads. */
const WEEK_MAX = Math.max(...WEEK.map((d) => d.h));
const WEEK_TOTAL = WEEK.reduce((sum, d) => sum + d.h, 0);

/** Timesheets: five bars, one per day. Hover or focus a day to read it; the default reads the week. */
function WeekChart() {
  const [active, setActive] = useState<number | null>(null);
  const picked = active === null ? null : WEEK[active];
  return (
    <div className="mt-5 rounded-xl border border-border bg-background p-4" onPointerLeave={() => setActive(null)}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-3xl font-semibold tracking-tight">{picked ? picked.h : WEEK_TOTAL} h</span>
        <span className="rounded-full bg-success/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-success-ink">{picked ? "logged" : "approved"}</span>
        <span className="ml-auto font-mono text-xs text-muted-foreground">{picked ? picked.day : "Demo week"}</span>
      </div>
      <div className="mt-4 flex h-24 items-end gap-2 sm:gap-3">
        {WEEK.map((d, i) => (
          <button
            key={d.day}
            type="button"
            aria-label={`${d.day}: ${d.h} hours (demo)`}
            onPointerEnter={() => setActive(i)}
            onFocus={() => setActive(i)}
            onBlur={() => setActive(null)}
            className="focus-ring group flex h-full flex-1 items-end rounded-md"
          >
            <span
              style={{ height: `${(d.h / WEEK_MAX) * 100}%` }}
              className={cn("block w-full rounded-md bg-[hsl(var(--acc)/0.35)] transition-colors", active === i && "bg-[hsl(var(--acc))]")}
            />
          </button>
        ))}
      </div>
      <div className="mt-1.5 flex gap-2 font-mono text-[11px] text-muted-foreground sm:gap-3">
        {WEEK.map((d) => (
          <span key={d.day} className="flex-1 text-center">
            {d.day}
          </span>
        ))}
      </div>
    </div>
  );
}

const PINS = [
  { x: "-62px", y: "-44px", tip: "Person A, in 08:52" },
  { x: "58px", y: "-52px", tip: "Person B, in 09:01" },
  { x: "-70px", y: "30px", tip: "Person C, in 09:14 (late)", late: true },
  { x: "66px", y: "34px", tip: "Person D, in 08:47" },
  { x: "0px", y: "-82px", tip: "Person E, in 08:58" }
];

/** Attendance: a stylised map, a dashed site fence, and a count that fans five pins out when pressed. */
function PinMap() {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative mt-5 h-56 overflow-hidden rounded-xl border border-border bg-muted/60">
      <svg aria-hidden className="absolute inset-0 h-full w-full" viewBox="0 0 300 230" preserveAspectRatio="none">
        <g stroke="hsl(var(--background))" strokeWidth="7" fill="none">
          <path d="M0 60H300M0 150H300M70 0V230M210 0V230" />
        </g>
        <g stroke="hsl(var(--background))" strokeWidth="3" fill="none" opacity="0.8">
          <path d="M0 105H300M0 195H300M140 0V230M260 0V230M20 0V230" />
        </g>
        <path d="M-10 210 C80 170 120 240 310 170" stroke="hsl(var(--info) / 0.25)" strokeWidth="16" fill="none" />
      </svg>
      <span className="absolute left-3 top-3 rounded-md border border-border bg-card px-2 py-1 font-mono text-[11px] text-muted-foreground">Demo site</span>
      <div aria-hidden className="absolute left-1/2 top-1/2 -ml-[75px] -mt-[75px] h-[150px] w-[150px] rounded-full border-[1.5px] border-dashed border-[hsl(var(--acc))] bg-[hsl(var(--acc)/0.08)]" />
      <div className="landing-cluster absolute left-1/2 top-1/2" data-open={open}>
        {PINS.map((pin, i) => (
          <span
            key={pin.tip}
            title={pin.tip}
            style={{ "--x": pin.x, "--y": pin.y } as CSSProperties}
            className="landing-pin absolute -m-[17px] grid h-[34px] w-[34px] place-items-center rounded-full border-2 border-card bg-[hsl(var(--acc))] text-[11px] font-semibold text-[hsl(var(--lc-on))] shadow-md"
          >
            {String.fromCharCode(65 + i)}
            <i className={cn("absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-card", pin.late ? "bg-warning" : "bg-success")} />
          </span>
        ))}
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? "Fold the five people back into one count" : "Show the five people on site"}
          onClick={() => setOpen((v) => !v)}
          className="focus-ring absolute z-10 -m-[22px] grid h-11 w-11 place-items-center rounded-full bg-foreground text-sm font-semibold text-background shadow-lg transition-transform hover:scale-105"
        >
          5
        </button>
      </div>
    </div>
  );
}

const LIFECYCLE = ["Pre-join", "Onboard", "Probation", "Payroll", "Exit"];

/** People: an ID card that tilts toward a fine pointer, and the five lifecycle steps lighting in turn. */
function IdCard({ running, reduced }: { running: boolean; reduced: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(reduced ? LIFECYCLE.length : 0);

  useEffect(() => {
    if (reduced) {
      setStep(LIFECYCLE.length);
      return;
    }
    if (!running) return;
    const timer = window.setInterval(() => setStep((s) => (s >= LIFECYCLE.length ? 0 : s + 1)), 1300);
    return () => window.clearInterval(timer);
  }, [running, reduced]);

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const el = ref.current;
    if (!el || event.pointerType !== "mouse" || reduced) return;
    const rect = el.getBoundingClientRect();
    const px = (event.clientX - rect.left) / rect.width;
    const py = (event.clientY - rect.top) / rect.height;
    el.style.setProperty("--rx", `${((0.5 - py) * 14).toFixed(1)}deg`);
    el.style.setProperty("--ry", `${((px - 0.5) * 18).toFixed(1)}deg`);
    el.style.setProperty("--mx", `${(px * 100).toFixed(0)}%`);
    el.style.setProperty("--my", `${(py * 100).toFixed(0)}%`);
  };
  const onLeave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty("--rx", "0deg");
    el.style.setProperty("--ry", "0deg");
  };

  return (
    <>
      <div className="mt-5 flex justify-center" onPointerMove={onMove} onPointerLeave={onLeave}>
        <div
          ref={ref}
          aria-hidden
          className="landing-dark landing-idcard relative aspect-[1.58] w-full max-w-[17rem] overflow-hidden rounded-2xl p-4 shadow-xl ring-1 ring-inset ring-foreground/15"
        >
          <div className="relative flex justify-between font-mono text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <Check className="h-3.5 w-3.5 text-primary" /> Verified
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-success" /> Active
            </span>
          </div>
          <div className="absolute inset-x-4 bottom-4 flex items-end justify-between">
            <div>
              <b className="block text-lg font-semibold leading-tight">Sample Person</b>
              <small className="text-[13px] text-muted-foreground">Job title</small>
            </div>
            <div className="text-right font-mono text-[11px] text-muted-foreground">
              Employee ID
              <b className="block text-[13px] font-medium text-foreground">EMP-0000</b>
            </div>
          </div>
        </div>
      </div>
      <ol className="mt-5 flex" aria-label="From pre-joining to exit">
        {LIFECYCLE.map((label, i) => (
          <li key={label} className={cn("relative flex-1 pt-4 text-center text-[11.5px] transition-colors duration-500", i < step ? "text-foreground" : "text-muted-foreground")}>
            <span aria-hidden className={cn("absolute inset-x-0 top-1 h-0.5 transition-colors duration-500", i < step ? "bg-[hsl(var(--acc))]" : "bg-border")} />
            <span
              aria-hidden
              className={cn(
                "absolute left-1/2 top-0 -ml-[5px] h-2.5 w-2.5 rounded-full border-2 transition-colors duration-500",
                i < step ? "border-[hsl(var(--acc))] bg-[hsl(var(--acc))]" : "border-border bg-card"
              )}
            />
            {label}
          </li>
        ))}
      </ol>
    </>
  );
}

/**
 * People: the HR jobs that run without anyone remembering to. Every line maps to code, and the pill is READ from
 * PLAN_TIER_LIMITS through `pillFor` (nothing about a plan is typed here). The schedule itself is on the
 * automation timeline (#automation), so these are one line each.
 *   probation  workers/hr-probation-review.worker.ts   08:45 daily, once per review, manager or HR (gate hrmsCoreEnabled)
 *   documents  workers/hr-document-expiry.worker.ts    30 and 7 days before expiry (hrmsDocumentsEnabled)
 *   checklist  workers/hr-checklist-digest.worker.ts   assignee, or HR; weekly while open (hrmsOnboardingEnabled)
 *   exits      workers/hr-exit.worker.ts               an ACCEPTED exit is completed at the end of the last working day (hrmsOffboardingEnabled)
 *   policy     controllers/hr-policy-library.controller.ts POST /draft: hr:config, AI, "never stored"; HR reviews the draft (the route asserts the documents module: hrmsDocumentsEnabled)
 *   celebrate  ai-capability.registry.ts "celebration_messages": birthday / anniversary text, templates when AI is off;
 *              services/celebrations.service.ts: needs Attendance & Leave on (attendanceEnabled)
 */
const HR_JOBS: Array<{ title: string; body: string; gate: CapabilityGate }> = [
  { title: "Probation review reminders", body: "A manager, or HR, is told a review has fallen due. Once per review.", gate: "hrmsDocumentsEnabled" },
  { title: "Document expiry sweep", body: "The person and HR are reminded 30 and 7 days ahead.", gate: "hrmsDocumentsEnabled" },
  { title: "Overdue checklist digest", body: "Each assignee, or HR, hears about late tasks, weekly while they stay open.", gate: "hrmsOnboardingEnabled" },
  { title: "Exits", body: "An accepted exit is completed at the end of the last working day.", gate: "hrmsOffboardingEnabled" },
  { title: "Policy draft from a file", body: "Upload a document and AI drafts a policy for HR to review. The upload is not stored.", gate: "hrmsDocumentsEnabled" },
  { title: "Celebration messages", body: "Birthday and work-anniversary notes, written once; templates when AI is off.", gate: "attendanceEnabled" }
];

function HrAutomation() {
  return (
    <div className="mt-5 border-t border-border pt-4">
      <p className="text-[11px] font-bold uppercase tracking-wider text-[hsl(var(--acc))]">HR that runs itself</p>
      <ul className="mt-2 grid gap-2">
        {HR_JOBS.map((job) => {
          const pill = pillFor(job.gate);
          return (
            <li key={job.title} className="flex items-start gap-2 text-[13px] leading-5">
              <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[hsl(var(--acc))]" aria-hidden />
              <span className="min-w-0">
                <b className="font-semibold">{job.title}</b>
                {pill && <span className="ml-1.5 whitespace-nowrap rounded-full border border-border px-1.5 py-px text-[10.5px] text-muted-foreground">{pill}</span>}
                <span className="block text-muted-foreground">{job.body}</span>
              </span>
            </li>
          );
        })}
      </ul>
      <a href="#automation" className="focus-ring mt-2.5 inline-block rounded text-xs font-medium text-primary hover:underline">
        See when each one runs
      </a>
    </div>
  );
}

/** Tickets: three lanes of sample cards; the first lane's second card slides into the middle lane and back. */
function MiniKanban() {
  const card = "rounded-lg border border-border bg-background px-2.5 py-2 text-xs font-medium";
  const id = "mt-0.5 block font-mono text-[10px] font-normal text-muted-foreground";
  return (
    <div aria-hidden className="mt-5 grid grid-cols-3 gap-2">
      {[
        { name: "To do", cards: ["Sample task A", "Sample task B"] },
        { name: "Doing", cards: ["Sample task C"] },
        { name: "Done", cards: ["Sample task D"] }
      ].map((lane, li) => (
        <div key={lane.name} className="rounded-lg bg-muted/60 p-1.5">
          <h5 className="mb-1.5 px-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{lane.name}</h5>
          <div className="space-y-1.5">
            {lane.cards.map((name, ci) => (
              <div key={name} className={cn(card, li === 0 && ci === 0 && "landing-kmove relative z-10 border-[hsl(var(--acc))] shadow-md")}>
                {name}
                <small className={id}>DEMO-{li * 2 + ci + 1}</small>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const AGENTS: Array<{ name: string; does: string; icon: LucideIcon; y: number }> = [
  // TOUR "Tickets that arrive already sorted"; FEATURES "A weekly update leadership actually reads"; "Changes reviewed before they ship".
  { name: "Triage", does: "Labels, de-duplicates", icon: Ticket, y: 17 },
  { name: "Reporter", does: "Drafts the weekly update", icon: BarChart3, y: 50 },
  { name: "Reviewer", does: "Checks before it ships", icon: Check, y: 83 }
];

/** AI teammates: a router on the left, three agents on the right; the active agent gets a pulse down its wire. */
function AgentRelay({ running, reduced }: { running: boolean; reduced: boolean }) {
  const [active, setActive] = useState(0);
  const [bump, setBump] = useState(0);

  const pick = useCallback((i: number) => {
    setActive(i);
    setBump((b) => b + 1);
  }, []);

  useEffect(() => {
    if (!running || reduced) return;
    const timer = window.setInterval(() => setActive((a) => (a + 1) % AGENTS.length), 2800);
    return () => window.clearInterval(timer);
  }, [running, reduced]);

  return (
    <div className="relative mt-5 h-52">
      <svg aria-hidden className="absolute inset-0 h-full w-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
        {AGENTS.map((agent, i) => {
          const d = `M 14 50 C 30 50, 30 ${agent.y}, 42 ${agent.y}`;
          return (
            <g key={agent.name} fill="none">
              <path d={d} stroke={i === active ? "hsl(var(--acc))" : "hsl(var(--border))"} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
              {i === active && !reduced && (
                <path key={`${active}-${bump}`} className="landing-relay-pulse" d={d} pathLength={1} stroke="hsl(var(--acc))" strokeWidth="3" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              )}
            </g>
          );
        })}
      </svg>
      <span aria-hidden className="absolute left-[14%] top-1/2 grid h-10 w-10 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-border bg-card text-[hsl(var(--acc))] shadow-md">
        <Route className="h-5 w-5" />
      </span>
      {AGENTS.map((agent, i) => (
        <button
          key={agent.name}
          type="button"
          aria-pressed={i === active}
          onClick={() => pick(i)}
          style={{ top: `${agent.y}%` }}
          className={cn(
            "focus-ring absolute right-0 flex h-[3.25rem] w-[60%] -translate-y-1/2 items-center gap-2.5 rounded-xl border bg-card px-2.5 text-left transition-[border-color,box-shadow] duration-300",
            i === active ? "border-[hsl(var(--acc))] shadow-[0_0_0_4px_hsl(var(--acc)/0.15)]" : "border-border"
          )}
        >
          <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-lg transition-colors", i === active ? "bg-[hsl(var(--acc))] text-[hsl(var(--lc-on))]" : "bg-muted text-muted-foreground")}>
            <agent.icon className="h-4 w-4" aria-hidden />
          </span>
          <span className="min-w-0">
            <b className="block text-[13.5px] leading-tight">{agent.name}</b>
            <small className="block truncate text-[11.5px] text-muted-foreground">{agent.does}</small>
          </span>
        </button>
      ))}
    </div>
  );
}

/** Insights: gridlines and a line that draws itself once the tile is on screen (`data-in`). */
function Sparkline({ shown }: { shown: boolean }) {
  return (
    <svg aria-hidden data-in={shown} className="mt-5 h-24 w-full" viewBox="0 0 400 96" preserveAspectRatio="none">
      <path d="M0 24H400M0 56H400M0 88H400" stroke="hsl(var(--border))" strokeDasharray="2 5" fill="none" vectorEffect="non-scaling-stroke" />
      <path
        className="landing-spark-line"
        pathLength={1}
        d="M0 76 C40 72 60 46 100 54 S160 80 200 58 260 28 300 36 360 20 400 12"
        fill="none"
        stroke="hsl(var(--acc))"
        strokeWidth="2.4"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/* ------------------------------------------------------------------ section */

export function ModulesSection({ copy }: { copy: Record<ModuleId, ModuleCopy> }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(rootRef);
  const reduced = usePrefersReducedMotion();
  const [roleId, setRoleId] = useState("all");
  const role = ROLES.find((r) => r.id === roleId) ?? ROLES[0];
  const pick = role.tiles.length > 0;

  const choose = (id: string, el: HTMLElement) => {
    setRoleId(id);
    // Centre the chosen pill inside its scroller on a phone. `block: nearest` so the page itself
    // never scrolls vertically for this.
    el.scrollIntoView({ inline: "center", block: "nearest", behavior: reduced ? "auto" : "smooth" });
  };

  const widget: Record<ModuleId, ReactNode> = {
    timesheets: <WeekChart />,
    attendance: <PinMap />,
    people: (
      <>
        <IdCard running={onScreen} reduced={reduced} />
        <HrAutomation />
      </>
    ),
    tickets: <MiniKanban />,
    ai: <AgentRelay running={onScreen} reduced={reduced} />,
    insights: <Sparkline shown={onScreen || reduced} />,
    payroll: (
      <div className="mt-5 max-h-44 overflow-hidden rounded-xl">
        <ScreenshotFrame src="/product/payroll-export.png" alt="The payroll export screen: a month of approved hours, leave and late marks ready to hand to a payroll provider." />
      </div>
    )
  };

  return (
    <div ref={rootRef} data-paused={!onScreen}>
      <Reveal>
        <SectionHead
          eyebrow="The product"
          title="Everything that touches a working hour."
          lead="Attendance and People stay off until you switch them on, so a team that only wants timesheets gets only timesheets."
        />
      </Reveal>

      <Reveal className="mt-8">
        <div className="grid items-center gap-x-7 gap-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5 lg:grid-cols-[auto_1fr]">
          <div role="group" aria-label="Show the product for a role" className="landing-scrollx -mx-1 flex gap-1.5 overflow-x-auto px-1 py-1">
            {ROLES.map((r) => (
              <button
                key={r.id}
                type="button"
                aria-pressed={roleId === r.id}
                onClick={(event) => choose(r.id, event.currentTarget)}
                className={cn(
                  "focus-ring h-9 shrink-0 whitespace-nowrap rounded-full border px-3.5 text-sm font-medium transition-colors",
                  roleId === r.id ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:border-primary hover:text-primary"
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
          <ul aria-live="polite" key={role.id} className="flex flex-wrap gap-x-6 gap-y-1.5 text-sm text-muted-foreground motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-1">
            {role.lines.map((line) => (
              <li key={line} className="flex items-start gap-2">
                <Check className="mt-1 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                {line}
              </li>
            ))}
          </ul>
        </div>
      </Reveal>

      <div data-pick={pick} className="landing-bento mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
        {TILES.map((tile, index) => {
          const text = copy[tile.id];
          const hit = role.tiles.includes(tile.id);
          return (
            <Reveal key={tile.id} delay={(index % 3) * 70} className={cn("flex min-w-0 flex-col", tile.span)}>
              <article
                data-hit={hit}
                className={cn(
                  "landing-tile",
                  `landing-acc-${tile.acc}`,
                  "flex min-w-0 flex-1 flex-col rounded-2xl border border-border bg-card p-5 shadow-soft sm:p-6"
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[hsl(var(--acc))]">
                    <tile.icon className="h-4 w-4" aria-hidden />
                    {tile.kick}
                  </span>
                  {text.tier && <span className="rounded-full border border-border px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{text.tier}</span>}
                </div>
                <h3 className="mt-3 text-lg font-bold leading-snug tracking-tight">{text.title}</h3>
                <p className="mt-2 text-[15px] leading-6 text-muted-foreground">{text.body}</p>
                <div className="mt-auto min-w-0">{widget[tile.id]}</div>
              </article>
            </Reveal>
          );
        })}
      </div>
    </div>
  );
}
