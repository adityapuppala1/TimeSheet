/**
 * WHAT: the six small animated scenes the "A day in TimeSphere" stage plays, one per step.
 *
 * EVERYTHING IN HERE IS DEMO DATA: the names, times, hours, ticket ids and commands are invented to
 * show the shape of the thing, and the stage is labelled "demo". What each scene SHOWS is checked
 * against the code (docs/MARKETING_PAGES.md):
 *   face      - liveness challenge that asks for a head turn kept level (face.service.ts
 *               CHALLENGE_PROMPTS, face.controller.ts /face/challenge), then a match.
 *   site      - geofenced work sites with a radius (attendance-site.service.ts) and a rotating
 *               single-use code on a shared screen that people scan from their own phone
 *               (attendance-kiosk.service.ts / .controller.ts).
 *   ci        - CI posting test runs, SARIF scan results and a quality gate to the org's webhook
 *               (devops-webhook.controller.ts: /test-runs, /findings/sarif, /quality-gate), then the three
 *               delivery AI capabilities of ai-capability.registry.ts: ci_failure_triage (L355, "severity and
 *               likely root cause", posted on the ticket by security-report.service.ts#maybePostCiFailureTriageComment,
 *               called from /test-runs); security_finding_triage (L365, "real or a false positive", CRITICAL and
 *               HIGH only, maybeTriageFindingWithAI); pr_review_summary (L375, git-webhook.controller.ts, GitHub
 *               only, on the PR's "opened" action). The webhook's `provider` is free text, so no CI vendor is
 *               named. Tickets: a CRITICAL/HIGH finding with no ticket gets one (maybeAutoCreateTicketForFinding),
 *               a failed run only where autoCreateTicketOnCiFailureEnabled is on. Every AI step is an admin toggle
 *               (ciFailureTriageEnabled, findingTriageEnabled, aiPrReviewSummaryEnabled). There is
 *               deliberately NO "commit linked to a ticket" claim: only an optional ticketKey on a
 *               finding exists, which is not what that picture said.
 *   studio    - Requirements Studio: an interview, a generated document, tickets proposed one by one
 *               for accept/reject (requirements-doc.controller.ts /interview/turn, /generate,
 *               /materialize-tickets via createProposal).
 *   mcp       - the workspace MCP server (mcp.controller.ts at /api/mcp). Tool names are real
 *               (mcp-tools.ts: who_is_off, log_timesheet_entry). log_timesheet_entry creates a DRAFT
 *               only - the person submits it - so the scene says "draft".
 *   week      - hours against tickets, then a manager's approval.
 *
 * Each scene is mounted only while it is the active step, so its CSS animations (landing.css) start
 * when it appears and nothing runs for the other five.
 */
import { ArrowLeft, Check, Clock, GitPullRequest, KeyRound, MapPin, ScanFace, ShieldCheck, Sparkles, Ticket, XCircle } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { cn } from "../../../lib/utils";
import "./landing.css";

/** Entry delay in seconds for the `landing-pop` animation. */
const t = (seconds: number): CSSProperties => ({ ["--t" as string]: `${seconds}s` });

function Row({ icon, children, note, ok, delay }: { icon: ReactNode; children: ReactNode; note?: string; ok?: boolean; delay: number }) {
  return (
    <div
      className={cn(
        "landing-pop flex items-center gap-2.5 rounded-xl border px-3.5 py-3 text-[14.5px]",
        ok ? "border-success/45 bg-success/10" : "border-border bg-foreground/[0.035]"
      )}
      style={t(delay)}
    >
      <span className={cn("shrink-0 [&>svg]:h-[17px] [&>svg]:w-[17px]", ok ? "text-success" : "text-primary")}>{icon}</span>
      <span className="min-w-0">{children}</span>
      {note && <em className="ml-auto whitespace-nowrap pl-2 font-mono text-xs not-italic text-muted-foreground">{note}</em>}
    </div>
  );
}

function Stamp({ icon, title, small, delay }: { icon: ReactNode; title: string; small: string; delay: number }) {
  return (
    <div className="landing-pop flex items-center gap-2.5 rounded-xl bg-primary px-4 py-3.5 text-base font-semibold text-primary-foreground" style={t(delay)}>
      <span className="[&>svg]:h-[22px] [&>svg]:w-[22px]">{icon}</span>
      <span>
        {title}
        <small className="block text-[12.5px] font-medium opacity-80">{small}</small>
      </span>
    </div>
  );
}

/** A dark terminal-style panel. */
function Term({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-background px-4 py-4 font-mono text-[13px] leading-[1.75] text-foreground/80">
      <div className="mb-2.5 flex items-center gap-1.5" aria-hidden>
        <i className="h-[9px] w-[9px] rounded-full bg-foreground/15" />
        <i className="h-[9px] w-[9px] rounded-full bg-foreground/15" />
        <i className="h-[9px] w-[9px] rounded-full bg-foreground/15" />
        <span className="ml-auto text-[11.5px] text-muted-foreground">{title}</span>
      </div>
      {children}
    </div>
  );
}

const SCENE_GRID = "grid h-full items-center gap-7 md:grid-cols-2";
const SCENE_ONE = "mx-auto flex h-full w-full max-w-[36rem] items-center";

export function FaceScene() {
  return (
    <div className={SCENE_GRID}>
      <div className="relative mx-auto grid h-[280px] w-[230px] place-items-center overflow-hidden rounded-[22px] border border-border bg-foreground/[0.03]" style={{ ["--scan-to" as string]: "280px" }}>
        <div className="landing-face-turn">
          <svg viewBox="0 0 200 240" className="h-[210px] w-[170px] fill-none stroke-foreground opacity-90" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
            <path d="M100 20c42 0 62 30 62 78 0 52-28 100-62 100S38 150 38 98c0-48 20-78 62-78Z" />
            <path d="M66 84c8-6 18-6 26 0M108 84c8-6 18-6 26 0M72 100h16M112 100h16M100 106v26l-8 6M82 160c10 8 26 8 36 0" />
            <g className="fill-primary stroke-none">
              {[
                [80, 100],
                [120, 100],
                [100, 132],
                [82, 160],
                [118, 160],
                [100, 196],
                [44, 110],
                [156, 110],
                [100, 24]
              ].map(([cx, cy]) => (
                <circle key={`${cx}-${cy}`} className="landing-blink" cx={cx} cy={cy} r="2.6" />
              ))}
            </g>
          </svg>
        </div>
        <i className="landing-scan" aria-hidden />
        {(["left-3 top-3 border-r-0 border-b-0 rounded-tl-md", "right-3 top-3 border-l-0 border-b-0 rounded-tr-md", "left-3 bottom-3 border-r-0 border-t-0 rounded-bl-md", "right-3 bottom-3 border-l-0 border-t-0 rounded-br-md"] as const).map((c) => (
          <b key={c} aria-hidden className={cn("absolute h-[22px] w-[22px] border-2 border-primary", c)} />
        ))}
      </div>
      <div className="grid gap-2.5">
        <Row icon={<ScanFace />} note="face found" delay={0.3}>
          Look at the camera
        </Row>
        <Row icon={<ArrowLeft />} note="challenge" delay={1.6}>
          Slowly turn your head to one side
        </Row>
        <Row icon={<Check />} note="match" ok delay={3.7}>
          Liveness passed
        </Row>
        <Stamp icon={<Clock />} title="Clocked in at 09:02" small="Demo data" delay={4.5} />
      </div>
    </div>
  );
}

/** A fixed, made-up 13x13 pattern. It is a picture of a code, not a scannable one. */
const QR = Array.from({ length: 169 }, (_, i) => {
  const x = i % 13;
  const y = Math.floor(i / 13);
  const finder = (x < 4 && y < 4) || (x > 8 && y < 4) || (x < 4 && y > 8);
  return finder ? (x % 3 === 1 && y % 3 === 1) || x === 0 || y === 0 || x === 3 || y === 3 || x === 9 || x === 12 || y === 9 || y === 12 : (x * 7 + y * 13 + x * y) % 5 < 2;
});

export function SiteScene() {
  return (
    <div className={SCENE_GRID}>
      <div
        className="landing-gmap relative mx-auto aspect-[300/280] w-full max-w-[300px] overflow-hidden rounded-[18px] border border-border"
        style={{
          backgroundImage:
            "linear-gradient(hsl(var(--border)) 1px, transparent 1px), linear-gradient(90deg, hsl(var(--border)) 1px, transparent 1px)",
          backgroundSize: "34px 34px"
        }}
      >
        <span className="absolute left-3 top-2.5 font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">HQ site, 150 m radius (demo)</span>
        <div className="absolute left-[60%] top-[48%] -ml-20 -mt-20 h-40 w-40 rounded-full border-[1.5px] border-dashed border-primary bg-primary/10">
          <i className="absolute left-1/2 top-1/2 -ml-1 -mt-1 h-2 w-2 rounded-full bg-primary" />
        </div>
        <i className="landing-walker absolute left-[8%] top-[80%] -ml-[7px] -mt-[7px] h-3.5 w-3.5 rounded-full bg-foreground shadow-[0_0_0_5px_hsl(var(--foreground)/0.18)]" />
      </div>
      <div className="grid gap-3.5">
        <Row icon={<MapPin />} note="punch tagged" ok delay={3.2}>
          Inside the HQ site
        </Row>
        <div className="landing-pop flex items-center gap-3.5" style={t(3.9)}>
          <div className="grid h-[118px] w-[118px] shrink-0 grid-cols-[repeat(13,1fr)] gap-px rounded-xl bg-white p-2.5 ring-1 ring-border" aria-hidden>
            {QR.map((on, i) => (
              <i key={i} className={cn("rounded-[1px]", on ? "bg-slate-900" : "bg-transparent")} />
            ))}
          </div>
          <p className="text-sm text-muted-foreground">
            <b className="block text-[15px] text-foreground">Shared screen</b>A code that keeps changing. People scan it with their own phone to punch in or out.
          </p>
        </div>
      </div>
    </div>
  );
}

const PIPE = ["tests", "scan", "quality gate"];

export function CiScene() {
  return (
    <div className={SCENE_ONE}>
      <div className="w-full">
        <div className="landing-pop" style={t(0)}>
          <Term title="your CI, posting to your webhook">
            <div>
              <span className="text-primary">ci &rsaquo;</span> <span className="text-foreground">post test results and scan results to the webhook</span>
            </div>
          </Term>
        </div>
        <div className="my-3.5 flex items-center">
          {PIPE.map((job, i) => (
            <div key={job} className="flex flex-1 items-center first:flex-none last:flex-none">
              {i > 0 && <u className="h-px min-w-2.5 flex-1 bg-border" aria-hidden />}
              <span className="landing-pop flex items-center gap-2 whitespace-nowrap rounded-full border border-border px-3 py-2 font-mono text-[12.5px] text-muted-foreground" style={t(0.5 + i * 0.2)}>
                <i className="landing-dot-ok h-2 w-2 rounded-full bg-muted-foreground" style={t(1 + i * 0.6)} />
                {job}
              </span>
            </div>
          ))}
        </div>
        <div className="grid gap-2">
          <Row icon={<XCircle />} note="test run failed" delay={2.4}>
            Failing build, log attached
          </Row>
          <Row icon={<Sparkles />} note="AI, on a ticket" delay={3.1}>
            Severity and a likely root cause
          </Row>
          <Row icon={<ShieldCheck />} note="critical and high" delay={3.8}>
            Scanner finding judged real or a false positive
          </Row>
          <Row icon={<Ticket />} note="opt-in" ok delay={4.5}>
            Ticket opened, triage posted as a comment
          </Row>
          <Row icon={<GitPullRequest />} note="GitHub, on open" delay={5.2}>
            Pull request summary on its ticket
          </Row>
        </div>
        <p className="landing-pop mt-3 text-xs text-muted-foreground" style={t(5.6)}>
          Demo. Each AI step is switched on by an admin; none runs until then.
        </p>
      </div>
    </div>
  );
}

export function StudioScene() {
  return (
    <div className={SCENE_GRID}>
      <div className="grid gap-2.5">
        <div className="landing-pop max-w-[92%] rounded-2xl rounded-bl bg-foreground/[0.07] px-3.5 py-2.5 text-sm leading-snug" style={t(0.2)}>
          Who approves leave longer than five days?
        </div>
        <div className="landing-pop ml-auto max-w-[92%] rounded-2xl rounded-br bg-primary px-3.5 py-2.5 text-sm font-medium leading-snug text-primary-foreground" style={t(1.2)}>
          The department head, then HR.
        </div>
        <div className="landing-pop max-w-[92%] rounded-2xl rounded-bl bg-foreground/[0.07] px-3.5 py-2.5 text-sm leading-snug" style={t(2.1)}>
          Got it. I have enough to draft the document.
        </div>
      </div>
      <div className="landing-pop rounded-2xl border border-border bg-foreground/[0.035] p-4" style={t(2.8)}>
        <h5 className="mb-2.5 font-mono text-[11px] font-medium uppercase tracking-[0.1em] text-primary">Requirements, leave approvals (demo)</h5>
        {[
          ["90%", 3],
          ["72%", 3.15],
          ["82%", 3.3]
        ].map(([w, d]) => (
          <i key={d} className="landing-line my-[7px] block h-[7px] rounded bg-foreground/15" style={{ ...t(Number(d)), ["--w" as string]: w }} />
        ))}
        {["Two-step approval rule", "Notify HR on approval", "Balance check before submit"].map((title, i) => (
          <div key={title} className="landing-pop mt-2 flex items-center gap-2 rounded-lg border border-border px-2.5 py-2 text-[13.5px]" style={t(4 + i * 0.4)}>
            <Check className="h-[15px] w-[15px] shrink-0 text-success" aria-hidden />
            {title}
            <em className="ml-auto font-mono text-[11.5px] not-italic text-muted-foreground">proposed</em>
          </div>
        ))}
      </div>
    </div>
  );
}

export function McpScene() {
  return (
    <div className={SCENE_ONE}>
      <div className="w-full">
        <Term title="your-workspace /api/mcp">
          <div className="landing-pop" style={t(0.3)}>
            <span className="text-primary">you &rsaquo;</span> <span className="text-foreground">who is off tomorrow? and log 2h on the mail retry</span>
          </div>
          <div className="landing-pop" style={t(1.5)}>
            <span className="text-muted-foreground">&rarr; tool</span> who_is_off <span className="text-success">ok, 2 people</span>
          </div>
          <div className="landing-pop" style={t(2.5)}>
            <span className="text-muted-foreground">&rarr; tool</span> log_timesheet_entry <span className="text-success">ok, 2.0 h saved as a draft</span>
          </div>
          <div className="landing-pop" style={t(3.6)}>
            <span className="text-primary">client &rsaquo;</span> Two people are off tomorrow. I saved a 2 hour draft; open TimeSphere to submit it.
          </div>
        </Term>
        <div className="mt-3">
          <Row icon={<KeyRound />} note="per credential" delay={4.4}>
            Each credential acts as one user, with that user&apos;s permissions
          </Row>
        </div>
      </div>
    </div>
  );
}

const WEEK: Array<[string, number[]]> = [
  ["TS-4821 Mail retry", [3, 4, 2, 0, 3]],
  ["TS-4790 Leave rules", [2, 2, 4, 5, 3]],
  ["Stand-up and review", [3, 2, 2, 3, 2]]
];

export function WeekScene() {
  let n = 0;
  return (
    <div className={SCENE_ONE}>
      <div className="w-full">
        <div role="img" className="grid grid-cols-[4.5rem_repeat(5,1fr)] items-center gap-1.5 sm:grid-cols-[9.5rem_repeat(5,1fr)]" aria-label="A demo week of logged hours">
          <span />
          {["Mon", "Tue", "Wed", "Thu", "Fri"].map((d) => (
            <span key={d} className="text-center font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
              {d}
            </span>
          ))}
          {WEEK.map(([label, hours]) => [
            <span key={label} className="truncate text-[11.5px] sm:text-[13.5px]">
              {label}
            </span>,
            ...hours.map((h, i) => {
              const delay = 0.3 + n++ * 0.17;
              return (
                <div key={`${label}-${i}`} className="relative grid h-[30px] place-items-center overflow-hidden rounded-lg bg-foreground/5 font-mono text-[10.5px] text-primary-foreground sm:h-9 sm:text-xs">
                  {h > 0 && (
                    <>
                      <i className="landing-cell-fill absolute inset-0 bg-primary" style={t(delay)} />
                      <span className="relative">{h}h</span>
                    </>
                  )}
                </div>
              );
            })
          ])}
        </div>
        <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
          <Row icon={<Clock />} delay={3.2}>
            Week total
            <span className="ml-3 font-mono text-[15px] text-foreground">40.0 h</span>
          </Row>
          <Stamp icon={<Check />} title="Approved" small="By the manager (demo)" delay={4} />
        </div>
      </div>
    </div>
  );
}
