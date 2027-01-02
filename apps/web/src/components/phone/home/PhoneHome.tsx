/**
 * WHAT: Home on a phone. The working day first, then what needs the person, then their team, people or workspace by right, their
 * tickets, hours, celebrations and goals. Every figure comes from the reads the dashboard and the pages behind each link use.
 * WHO renders this: pages/Home.tsx, only inside the phone frame.
 */
import { useQuery } from "@tanstack/react-query";
import { BarChart3, CalendarPlus2, Clock, FileText, ListChecks, LogIn, LogOut, Megaphone, ClipboardList, Ticket as TicketIcon, TriangleAlert, X } from "lucide-react";
import { lazy, Suspense, useLayoutEffect, useSyncExternalStore, type CSSProperties } from "react";
import { Link } from "react-router";
import { hrInsightFactText, phoneLookOf } from "@timesheet/shared";
import { useDismissed } from "../../../hooks/use-dismissed";
import { dashboardAdminTiles } from "../../../lib/admin-tiles";
import { dayOffWeight, dayStatusLookup } from "../../../lib/day-grid";
import { formatDate, formatHours, formatNumber } from "../../../lib/format";
import { localDateKey } from "../../../lib/local-day";
import { thumbOf } from "../../../lib/rich-text";
import { longDate } from "../../../lib/local-moment";
import { dueLabel } from "../../../lib/hr-checklists";
import { myDocumentPath, myJoiningTasks } from "../../../lib/joining-tasks";
import { pageAllowed, useModuleAllowed } from "../../../lib/module-access";
import { isLoggedStatus, joinDayOf, likeForLikeWindow, summarisePersonalPeriod, type PersonalRow } from "../../../lib/personal-period";
import { restsToday } from "../../../lib/missed-punch-nudge";
import { usePunchInGate } from "../../../lib/punch-in-gate";
import { runInBackground } from "../../../lib/run-in-background";
import { currentTheme, subscribeTheme } from "../../../lib/theme";
import { useHrmsStatus } from "../../../lib/use-hrms";
import { useWorkingDays } from "../../../lib/use-planning";
import { attendanceApi, attendanceTeamApi, type MyToday } from "../../../services/attendance-api";
import { fileUrl, reportApi, timesheetApi } from "../../../services/api";
import { HR_MY_ANNOUNCEMENTS_KEY, hrAnnouncementsApi } from "../../../services/hr-announcements-api";
import { hrChecklistsApi, hrMyChecklistTasksKey } from "../../../services/hr-api";
import { useAuthStore } from "../../../store/auth";
import { actionPath } from "../../joining/ChecklistActionLink";
import { CelebrationsStrip } from "../../attendance/Celebrations";
import { GoalsGlanceCard } from "../../GoalsGlanceCard";
import { useMyToday, usePunchOut } from "../../PunchIn";
import { SetupChecklistCard } from "../../SetupChecklistCard";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { useApprovalSources } from "../../useApprovalSources";
import { DayBar, dayWindow, Figures, Note, PhoneItem, PhoneList, PhoneSection, Pill, SectionLink } from "../kit";
import { HoldButton } from "./HoldButton";
import { canPunchIn, canPunchOut, clockOf, daySentence, dayStatusWord, greeting, hasPunchDay, homeDay, homeSections, hourMinutes, onClockOf, saysHoliday, todayOnClockOf, type HomeDay } from "./logic";
import { LookFace } from "./LookFace";
import { useMyDay } from "./my-day/use-my-day";
import { NextUp } from "./NextUp";
import { useHolidays, useHrBoard, useMyOpenTickets, useMySurveys } from "./reads";
import { Rolling } from "./Rolling";
import { useLocalWeather, useWeatherDetails, WeatherChip, WeatherLine, WeatherLocation, WeatherSetupLink, WeatherSky, type HomeWeather } from "../weather";
import { skyAt } from "./sky";
import { useNow } from "./use-now";
import "./phone-home.css";

// The drawing of the sky comes after the words: the head has its colour and its room without it.
const SkyGround = lazy(() => import("./SkyArt").then((m) => ({ default: m.SkyGround })));
const SunBand = lazy(() => import("./SkyArt").then((m) => ({ default: m.SunBand })));

const SHOWN = 3;
const MY_TASKS = "/app/my-work#hr-tasks";
type Sections = ReturnType<typeof homeSections>;

/** Monday of this week and today. The dashboard opens on the same window, so the two share their cached rows. */
function thisWeek(now: Date): { from: string; to: string; monday: Date } {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
  return { from: localDateKey(monday), to: localDateKey(now), monday };
}

function Failed({ what, onRetry }: Readonly<{ what: string; onRetry: () => unknown }>) {
  return (
    <div role="alert">
      <Note tone="bad" icon={TriangleAlert} action={<button type="button" className="focus-ring" onClick={() => runInBackground(Promise.resolve(onRetry()))}>Retry</button>}>
        {what} could not be loaded.
      </Note>
    </div>
  );
}

/* ---------------------------------- Head ---------------------------------- */

/** The top bar stands on the same sky for as long as Home is on the screen. */
function useSkyTopBar(top: string, ink: string): void {
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--hero-top", top);
    root.setProperty("--hero-ink", ink);
    return () => {
      root.removeProperty("--hero-top");
      root.removeProperty("--hero-ink");
    };
  }, [top, ink]);
}

function useSky(clock: Date) {
  const user = useAuthStore((s) => s.user);
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, () => "light" as const);
  const look = phoneLookOf(user?.phoneDesign, user?.appearance?.look) ?? "professional";
  const hour = clock.getHours() + clock.getMinutes() / 60;
  const sky = skyAt(look, theme === "dark", hour);
  useSkyTopBar(sky.colours[0], sky.ink);
  const vars = { "--hero-top": sky.colours[0], "--hero-ink": sky.ink, "--hero-soft": sky.soft, "--hero-work": sky.work, "--hero-now": sky.now } as CSSProperties;
  return { look, hour, sky, vars };
}

/** Where "now" stands on the day bar, in percent. */
function barPercent(day: HomeDay): number {
  const { from, to } = dayWindow(day.shift, day.parts, day.now);
  return ((day.now - from) / (to - from)) * 100;
}

/** The big figure: the time of day until the punch, then the hours at work. */
function DayFigure({ data, day, now, clock, welcomed }: Readonly<{ data: MyToday; day: HomeDay; now: Date; clock: Date; welcomed: boolean }>) {
  const status = dayStatusWord(data);
  const expected = day.expected ? `, of ${hourMinutes(day.expected)}` : "";
  return (
    <>
      {/* Under a welcome, a holiday is already said by the sentence below. */}
      {!(welcomed && saysHoliday(data)) && <span className="b-home-status" data-tone={status.tone} aria-live="polite">{status.label}</span>}
      <Rolling className="b-home-big" value={data.record ? hourMinutes(day.worked) : clockOf(now.toISOString())} />
      {data.record && <p>{`hours at work today${expected}`}</p>}
      <p>{daySentence(data, clock)}</p>
    </>
  );
}

function PunchButton({ data }: Readonly<{ data: MyToday }>) {
  const requestReopen = usePunchInGate((s) => s.requestReopen);
  const out = usePunchOut();
  if (canPunchIn(data)) {
    return (
      <HoldButton key="in" icon={<LogIn aria-hidden="true" />} onConfirm={() => requestReopen(true, true)}>
        Hold to punch in
      </HoldButton>
    );
  }
  if (!canPunchOut(data)) return null;
  return (
    <HoldButton key="out" icon={<LogOut aria-hidden="true" />} disabled={out.isPending} onConfirm={() => out.mutate()}>
      {out.isPending ? "Punching out…" : "Hold to punch out"}
    </HoldButton>
  );
}

function Hero({ now, sections, weather }: Readonly<{ now: Date; sections: Sections; weather: HomeWeather }>) {
  const user = useAuthStore((s) => s.user);
  const punchModule = useModuleAllowed("attendance.punch");
  const today = useMyToday();
  const data = hasPunchDay(today.data) ? todayOnClockOf(today.data, user?.timezone) : null;
  // Greeting, date, sky and the time of day follow where the person is now (the device); shift and punch keep their own zone.
  const clock = onClockOf(now, user?.timezone);
  const date = now.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  const day = data ? homeDay(data, clock) : null;
  const more = useWeatherDetails(weather);
  const { look, hour, sky, vars } = useSky(now);
  const { greeting: festive } = useHolidays(data, now);
  // On the person's own day, or a holiday with a welcome, its drawing takes the place of the sun, the weather and the festival.
  const mine = useMyDay(now);
  const loading = punchModule && today.isLoading;
  const failed = punchModule && today.isError && !today.data;
  return (
    <div data-tour="dashboard-overview">
      <header className="phone-hero b-sky" data-light={sky.light ? "" : undefined} style={vars}>
        <Suspense fallback={null}>
          <SkyGround look={look} sky={sky} />
        </Suspense>
        <div className="b-sky-who">
          <LookFace look={look} />
          <div className="min-w-0 flex-1">
            <h1>{mine?.heading ?? greeting(now, user?.name)}</h1>
            <p className="phone-hero-text">{date}</p>
          </div>
          <div className="b-sky-chip"><WeatherChip weather={weather.weather} label={weather.label} onOpen={more.open} /></div>
        </div>
        {mine ? mine.stage : <Suspense fallback={<div className="b-sky-band" data-look={look} />}>
          <SunBand look={look} sky={sky} bar={day && clock === now ? barPercent(day) : null} hour={hour} festival={festive?.festival} />
        </Suspense>}
        {/* Over the sky, under the words. A sky with lanterns or colours has no weather. */}
        {!mine && (!festive || festive.festival === "holiday") && <div className="b-sky-weather" aria-hidden="true"><WeatherSky weather={weather.weather} look={look} light={sky.light} /></div>}
        <div className="b-sky-mid">
          {data && day && <DayFigure data={data} day={day} now={now} clock={clock} welcomed={Boolean(mine)} />}
          <WeatherLine weather={weather.weather} onOpen={more.open} />
          <div className="b-sky-note">{weather.note}</div>
          <WeatherSetupLink weather={weather.weather} />
          {!mine && festive && !(festive.festival === "holiday" && saysHoliday(data)) && <p className="b-sky-greeting">{festive.text}</p>}
        </div>
        {loading && <div className="b-home-hold" aria-busy="true" aria-label="Loading your day" />}
        {failed && (
          <div className="b-home-hero-note">
            <Failed what="Your punch status" onRetry={() => today.refetch()} />
          </div>
        )}
        {data && day && (
          <>
            <DayBar shift={day.shift} parts={day.parts} now={day.now} label={day.label} />
            <PunchButton data={data} />
          </>
        )}
        {!data && !loading && !failed && sections.week && <LoggedToday log={sections.log} now={now} />}
      </header>
      {more.details}
    </div>
  );
}

/** Without attendance the head counts the time logged today. */
function LoggedToday({ log, now }: Readonly<{ log: boolean; now: Date }>) {
  const week = useWeekRows(now);
  const today = localDateKey(now);
  const hours = (week.data ?? []).filter((r) => String(r.workDate).startsWith(today) && isLoggedStatus(r.status)).reduce((n, r) => n + Number(r.totalHours), 0);
  return (
    <>
      <div className="b-home-figure">
        <div>
          <Rolling className="b-home-big" value={week.data ? formatHours(hours) : "—"} />
          <p>logged today</p>
        </div>
      </div>
      {log && (
        <Button asChild className="phone-hero-button">
          <Link to="/app/timesheet">
            <CalendarPlus2 aria-hidden="true" />
            Log time
          </Link>
        </Button>
      )}
    </>
  );
}

function useWeekRows(now: Date) {
  const user = useAuthStore((s) => s.user);
  const { from, to } = thisWeek(now);
  return useQuery({
    queryKey: ["timesheets", "mine", user?.id, from, to],
    queryFn: async () => (await timesheetApi.list({ from, to, userId: user?.id })) as PersonalRow[],
    enabled: Boolean(user?.id)
  });
}

/* ------------------------------ What needs you ----------------------------- */

interface Notice {
  key: string;
  icon: typeof Clock;
  tone: "bad" | "warn" | "info" | "main";
  title: string;
  text: string;
  to: string;
  /** Of news with a picture: it stands where the sign would. */
  picture?: string;
  dismiss?: () => void;
}

/** The same words the dashboard's banner keeps its dismissal under. */
function dailyState(status: { hours: number; escalated: boolean } | undefined): string {
  if (!status) return "none";
  if (status.escalated) return "escalated";
  return status.hours > 0 ? "logged" : "empty";
}

/** The dashboard's daily banner as a row. Same words to put it away, so it stays away on both. */
function useDailyNotice(sections: Sections): Notice | null {
  const daily = useQuery({ queryKey: ["daily-status", "today"], queryFn: () => reportApi.dailyStatus(), enabled: sections.dailyStatus });
  const today = useMyToday();
  const status = daily.data;
  const state = dailyState(status);
  const { dismissed, dismiss } = useDismissed("dashboard.daily-status", status ? `${status.date}:${state}` : null);
  if (!status || dismissed || !sections.dailyStatus) return null;
  const to = "/app/timesheet";
  if (state === "escalated") return { key: "daily", icon: TriangleAlert, tone: "bad", title: "Yesterday's log was escalated", text: "Your manager can see it. File today's entry before 5 PM.", to, dismiss };
  if (state !== "empty") return null;
  if (!status.reminderReceived && (today.isLoading || restsToday(today.data))) return null;
  return status.reminderReceived
    ? { key: "daily", icon: Clock, tone: "warn", title: "Daily reminder sent: log today's time", text: "An escalation follows tomorrow morning if today stays empty.", to, dismiss }
    : { key: "daily", icon: Clock, tone: "warn", title: "No time logged today yet", text: "Your manager sees it as soon as you log it.", to, dismiss };
}

/** A new joiner's open tasks, each leading to where it is done. */
function useJoiningNotices(): Notice[] {
  const user = useAuthStore((s) => s.user);
  const hrms = useHrmsStatus();
  const tasks = useQuery({ queryKey: hrMyChecklistTasksKey, queryFn: hrChecklistsApi.myTasks, enabled: hrms?.enabled.core === true, retry: false });
  const viewer = { id: user?.id ?? "", hrView: false };
  return myJoiningTasks(tasks.data?.items ?? [], user?.id).map((item): Notice => {
    const due = dueLabel(item.task);
    const action = item.task.action ? actionPath(item.task.action, item.subject, "mine", viewer) : null;
    return {
      key: item.task.id,
      icon: ListChecks,
      tone: due.tone === "danger" ? "bad" : "warn",
      title: item.task.title,
      text: `${due.text}. Joining task`,
      to: myDocumentPath(item, user?.id) ?? action ?? MY_TASKS
    };
  });
}

/** Where the rest of the list is, when Home shows only the first few of it. */
const moreLink = (joining: number, news: number, total: number) => {
  if (joining > SHOWN) return <SectionLink to={MY_TASKS}>{`All ${total}`}</SectionLink>;
  if (news > SHOWN) return <SectionLink to="/app/announcements">{`All ${total}`}</SectionLink>;
  return <span className="text-sm text-muted-foreground">{`${total} ${total === 1 ? "item" : "items"}`}</span>;
};

function Attention({ sections }: Readonly<{ sections: Sections }>) {
  const joining = useJoiningNotices();
  const daily = useDailyNotice(sections);
  const hrms = useHrmsStatus();
  const newsAllowed = useModuleAllowed("announcements.read");
  const news = useQuery({ queryKey: HR_MY_ANNOUNCEMENTS_KEY, queryFn: hrAnnouncementsApi.mine, enabled: newsAllowed && hrms?.enabled.announcements === true, staleTime: 5 * 60_000, retry: false });
  const surveys = useMySurveys();
  const unread = (news.data?.items ?? []).filter((a) => !a.read || (a.needsConfirm && a.confirmedAt === null));
  const open = (surveys.data?.items ?? []).filter((s) => !s.answered);
  const notices: Notice[] = [
    ...(daily ? [daily] : []),
    ...joining.slice(0, SHOWN),
    ...unread.slice(0, SHOWN).map((a): Notice => ({
      key: a.id,
      icon: Megaphone,
      tone: "info",
      picture: thumbOf(a.media)?.url,
      title: a.title,
      text: a.needsConfirm && a.confirmedAt === null ? "News from HR. Please confirm." : "News from HR",
      to: `/app/announcements?open=${a.id}`
    })),
    ...open.map((s): Notice => ({ key: s.id, icon: ClipboardList, tone: "main", title: s.title, text: `HR asks for your answer until ${longDate(s.closesAt)}`, to: `/app/surveys?open=${s.id}` }))
  ];
  if (notices.length === 0) return null;
  const total = notices.length + Math.max(0, unread.length - SHOWN) + Math.max(0, joining.length - SHOWN);
  return (
    <PhoneSection
      title="Needs your attention"
      end={moreLink(joining.length, unread.length, total)}
    >
      <PhoneList label="Needs your attention">
        {notices.map((n) =>
          n.dismiss ? (
            <li key={n.key} className="b-home-dismissable">
              <Link to={n.to} className="phone-item focus-ring">
                <span className="phone-tile" data-tone={n.tone}><n.icon aria-hidden="true" /></span>
                <span className="min-w-0 flex-1">
                  <span className="phone-item-title">{n.title}</span>
                  <span className="phone-item-text">{n.text}</span>
                </span>
              </Link>
              <button type="button" className="focus-ring" aria-label={`Dismiss: ${n.title}`} onClick={n.dismiss}>
                <X className="size-4.5" aria-hidden="true" />
              </button>
            </li>
          ) : (
            <PhoneItem key={n.key} icon={n.icon} tone={n.tone} title={n.title} text={n.text} to={n.to} mark={n.picture ? <img src={fileUrl(n.picture)} alt="" loading="lazy" className="size-10 shrink-0 rounded-[10px] bg-muted object-cover" /> : undefined} />
          )
        )}
      </PhoneList>
    </PhoneSection>
  );
}

/* -------------------------------- The team -------------------------------- */

function TeamNow() {
  const today = useMyToday();
  const on = Boolean(today.data?.enabled);
  const team = useQuery({ queryKey: ["attendance", "team", { pageSize: 1 }], queryFn: () => attendanceTeamApi.teamDay({ pageSize: 1 }), enabled: on, staleTime: 60_000, retry: false });
  if (!on || (team.data && team.data.total === 0)) return null;
  const s = team.data?.summary;
  return (
    <PhoneSection title="Your team now" end={<SectionLink to="/app/attendance/team">Team</SectionLink>}>
      {team.isError && <Failed what="Your team" onRetry={() => team.refetch()} />}
      {team.isLoading && <Skeleton className="h-[74px] w-full" />}
      {s && (
        <Figures
          of={[
            { value: formatNumber(s.PRESENT), label: "punched in" },
            { value: formatNumber(s.LEAVE), label: "on leave" },
            { value: formatNumber(s.PENDING + s.ABSENT), label: "not in" },
            ...(team.data?.late == null ? [] : [{ value: formatNumber(team.data.late), label: "late" }])
          ]}
        />
      )}
    </PhoneSection>
  );
}

const NOTHING = () => {};
const NO_ACTIONS = () => ({ approve: NOTHING, reject: NOTHING });
const NO_TIMESHEETS = { requestApprove: NOTHING, requestReject: NOTHING };

/** The newest of My approvals. Decisions are made there, with their notes and identity checks. */
function Waiting() {
  const { sources } = useApprovalSources(NO_ACTIONS, NO_TIMESHEETS, { listSignOffs: true });
  const rows = sources.flatMap((s) => s.rows).sort((a, b) => String(a.since ?? "").localeCompare(String(b.since ?? "")));
  const failed = sources.filter((s) => s.error);
  const loading = sources.some((s) => s.loading);
  const total = sources.reduce((n, s) => n + s.total, 0);
  if (rows.length === 0 && failed.length === 0) return null;
  return (
    <PhoneSection title="Waiting for you" end={<SectionLink to="/app/my-approvals">{loading || failed.length > 0 ? "All" : `All ${total}`}</SectionLink>}>
      <div className="b-home-rows">
        {failed.length > 0 && <Failed what="Some approvals" onRetry={() => failed.forEach((s) => s.retry())} />}
        {rows.length > 0 && (
          <PhoneList label="Waiting for you">
            {rows.slice(0, SHOWN).map((r) => (
              <PhoneItem key={r.key} icon={FileText} tone="info" title={`${r.name}: ${r.subject}`} text={r.details.find(Boolean) || undefined} to={r.type === "change" && r.open ? r.open : "/app/my-approvals"} />
            ))}
          </PhoneList>
        )}
      </div>
    </PhoneSection>
  );
}

/* --------------------------------- People --------------------------------- */

function People() {
  const { there, query: dashboard } = useHrBoard(true);
  const user = useAuthStore((s) => s.user);
  if (!there) return null;
  const d = dashboard.data;
  const figures = d
    ? [
        d.headcount?.state === "READY" && { value: formatNumber(d.headcount.data.people), label: "people", to: "/app/people" },
        d.joiners?.state === "READY" && { value: formatNumber(d.joiners.data.stillToJoin), label: "still to join" },
        d.leavers?.state === "READY" && { value: formatNumber(d.leavers.data.stillToLeave), label: "still to leave" },
        d.vacancies?.state === "READY" && { value: formatNumber(d.vacancies.data.vacant), label: "vacancies" }
      ].filter((f) => f !== false && f !== null && f !== undefined)
    : [];
  const facts = (d?.attention ?? []).filter((f) => pageAllowed(user, f.link));
  return (
    <PhoneSection title="People today" end={<SectionLink to="/app/people/dashboard">Dashboard</SectionLink>}>
      <div className="b-home-rows">
        {dashboard.isError && <Failed what="The HR figures" onRetry={() => dashboard.refetch()} />}
        {dashboard.isLoading && <Skeleton className="h-[74px] w-full" />}
        {figures.length > 0 && <Figures of={figures} />}
        {facts.length > 0 && (
          <PhoneList label="What waits for HR">
            {facts.slice(0, SHOWN).map((f) => (
              <PhoneItem key={f.code} icon={ClipboardList} tone="warn" title={hrInsightFactText(f)} text={f.due ? `By ${longDate(f.due)}` : undefined} to={f.link} />
            ))}
          </PhoneList>
        )}
      </div>
    </PhoneSection>
  );
}

/* -------------------------------- Workspace ------------------------------- */

const TILE_PAGES: Record<string, string> = {
  "Users · now": "/app/users",
  "Projects · now": "/app/projects",
  "Pending approvals · now": "/app/approvals",
  "Security risk score · now": "/app/security-insights"
};

function Workspace({ now, security }: Readonly<{ now: Date; security: boolean }>) {
  const user = useAuthStore((s) => s.user);
  const { from, to } = thisWeek(now);
  const admin = useQuery({ queryKey: ["admin-summary", from, to], queryFn: () => reportApi.admin({ from, to }), refetchInterval: 120_000, refetchIntervalInBackground: false });
  const risk = useQuery({ queryKey: ["reports", "security-insights"], queryFn: reportApi.securityInsights, enabled: security, refetchInterval: 60_000 });
  const comparisonLabel = likeForLikeWindow(from, to, now)?.label ?? "vs the previous period";
  const tiles = dashboardAdminTiles(admin.data, risk.data?.riskScore ?? null, { periodIn: "this week", comparisonLabel }).filter((t) => security || !t.label.startsWith("Security"));
  return (
    <PhoneSection title="Workspace, this week" end={<SectionLink to="/app?view=figures">Figures</SectionLink>}>
      {admin.isError && !admin.data && <Failed what="The workspace figures" onRetry={() => admin.refetch()} />}
      {admin.isLoading && <Skeleton className="h-[150px] w-full" />}
      {admin.data && (
        <Figures
          of={[
            ...tiles.map((t) => ({ value: t.value, label: t.label, to: TILE_PAGES[t.label] && pageAllowed(user, TILE_PAGES[t.label]) ? TILE_PAGES[t.label] : undefined })),
            { value: formatNumber(admin.data.workforce.notLogged), label: "Not yet logged" }
          ]}
        />
      )}
    </PhoneSection>
  );
}

/* ------------------------------- My tickets ------------------------------- */

function MyTickets() {
  const tickets = useMyOpenTickets(true);
  const list = tickets.data ?? [];
  if (tickets.data && list.length === 0) return null;
  const overdue = list.filter((t) => t.slaBreachAt).length;
  return (
    <PhoneSection title="My tickets" end={<SectionLink to="/app/tickets">{tickets.data ? `All ${list.length}` : "All"}</SectionLink>}>
      {tickets.isError && !tickets.data && <Failed what="Your tickets" onRetry={() => tickets.refetch()} />}
      {tickets.isLoading && <Skeleton className="h-[184px] w-full" />}
      {list.length > 0 && (
        <PhoneList label={overdue > 0 ? `My tickets, ${overdue} overdue` : "My tickets"}>
          {[...list]
            .sort((a, b) => Number(Boolean(b.slaBreachAt)) - Number(Boolean(a.slaBreachAt)))
            .slice(0, SHOWN)
            .map((t) => (
              <PhoneItem
                key={t.id}
                icon={TicketIcon}
                tone={t.slaBreachAt ? "bad" : "info"}
                title={t.title}
                text={`${t.key} · ${sentenceCase(t.status)}`}
                end={t.slaBreachAt ? <Pill tone="bad">Overdue</Pill> : undefined}
                to={`/app/tickets?open=${t.id}`}
              />
            ))}
        </PhoneList>
      )}
    </PhoneSection>
  );
}

const sentenceCase = (code: string) => code.charAt(0) + code.slice(1).toLowerCase().replaceAll("_", " ");

/* -------------------------------- My hours -------------------------------- */

function MyWeek({ now, sections }: Readonly<{ now: Date; sections: Sections }>) {
  const user = useAuthStore((s) => s.user);
  const workingDays = useWorkingDays();
  const rows = useWeekRows(now);
  const { from, to, monday } = thisWeek(now);
  const grid = useQuery({ queryKey: ["attendance", "day-grid", from, to], queryFn: () => attendanceApi.dayGrid(from, to), staleTime: 60_000, refetchOnMount: "always", retry: false, enabled: sections.dayGrid });
  const status = dayStatusLookup(grid.data);
  const week = summarisePersonalPeriod({
    rows: rows.data ?? [],
    from,
    to,
    userId: user?.id,
    joinedOn: joinDayOf(user),
    workingDays,
    dayOff: status && user?.id ? (key: string) => dayOffWeight(status.get(user.id, key)) : undefined
  });
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    const key = localDateKey(date);
    const hours = (week.entriesByDate.get(key) ?? []).filter((r) => isLoggedStatus(r.status)).reduce((n, r) => n + Number(r.totalHours), 0);
    return { key, date, hours, working: (workingDays ?? [1, 2, 3, 4, 5]).includes(date.getDay()) };
  }).filter((d) => d.working || d.hours > 0);
  const top = Math.max(8, ...days.map((d) => d.hours));
  const target = week.workingDaysToDate * 8;
  const rejected = week.byStatus.REJECTED ?? 0;
  // Drafts are not counted as logged, here as on the dashboard; My attendance counts them. So they are named.
  const drafts = week.byStatus.DRAFT ?? 0;
  const notes = [drafts > 0 ? `${formatHours(drafts)} in drafts, not sent yet` : "", week.pendingCount > 0 ? `${week.pendingCount} awaiting review` : "", rejected > 0 ? `${formatHours(rejected)} rejected` : ""].filter(Boolean);
  const timesheet = sections.log;
  return (
    <PhoneSection title="My hours this week" end={<SectionLink to={timesheet ? "/app/timesheet" : "/app/history"}>{timesheet ? "Timesheet" : "History"}</SectionLink>}>
      {rows.isError && !rows.data && <Failed what="Your hours" onRetry={() => rows.refetch()} />}
      {rows.isLoading && <Skeleton className="h-[176px] w-full" />}
      {rows.data && (
        <div className="phone-card">
          <p className="b-home-week-total">
            <b><Rolling value={formatHours(week.loggedHours)} /></b>
            {target > 0 && <span>{`of ${target}h to date`}</span>}
          </p>
          <ul className="b-home-bars" aria-label="Logged hours by day">
            {days.map((d) => (
              <li key={d.key} data-today={d.key === to ? "" : undefined}>
                <span className="b-home-value" aria-hidden="true">{d.key <= to ? Number(d.hours.toFixed(1)) : "\u00a0"}</span>
                <span className="b-home-track" aria-hidden="true">
                  <i style={{ transform: `scaleY(${d.hours / top})` }} />
                </span>
                <span className="b-home-day">{d.date.toLocaleDateString(undefined, { weekday: "short" })}</span>
                <span className="sr-only">{d.key <= to ? `${formatHours(d.hours)} on ${formatDate(d.key)}` : "Not yet"}</span>
              </li>
            ))}
          </ul>
          {notes.length > 0 && <p className="b-home-week-note">{notes.join(" · ")}</p>}
        </div>
      )}
    </PhoneSection>
  );
}

/* ---------------------------------- Page ---------------------------------- */

export function PhoneHome() {
  const user = useAuthStore((s) => s.user);
  const now = useNow();
  const sections = homeSections(user);
  const weather = useLocalWeather();
  return (
    <div className="b-home">
      <Hero now={now} sections={sections} weather={weather} />
      <div className="phone-cols b-home-body">
        <WeatherLocation home={weather} />
        <Attention sections={sections} />
        <NextUp now={now} tickets={sections.tickets} people={sections.people} />
        {sections.team && <TeamNow />}
        {sections.approvals && <Waiting />}
        {sections.people && <People />}
        {sections.workspace && <Workspace now={now} security={sections.security} />}
        {sections.tickets && <MyTickets />}
        {sections.week && <MyWeek now={now} sections={sections} />}
        <SetupChecklistCard />
        <CelebrationsStrip />
        <GoalsGlanceCard />
        <PhoneSection>
          <PhoneList>
            <PhoneItem
              icon={BarChart3}
              title={user?.permissions.includes("reports:view") ? "All figures" : "My figures"}
              text="Charts, the day timeline and projects, for any dates"
              to="/app?view=figures"
            />
          </PhoneList>
        </PhoneSection>
      </div>
    </div>
  );
}
