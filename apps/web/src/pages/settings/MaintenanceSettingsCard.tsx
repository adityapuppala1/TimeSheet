/**
 * WHAT: the "Maintenance" tab in Workspace Settings — schedule/enable the maintenance window,
 * watch who is online right now, warn them (in-app + email), and force-log-out the stragglers.
 * WHY split into its own file: same one-domain-per-file rule as every other card in this folder.
 * WHY the online list auto-refreshes: the whole point of the panel is "is anyone still in there?"
 * right before flipping the switch — a stale answer is worse than none. 30s matches the
 * server's picture, which itself moves in 5-minute lastSeenAt increments (see
 * api/src/middleware/auth.ts's throttle comment).
 * WHO calls the backing API: `controllers/maintenance.controller.ts`. SUPER_ADMINs are exempt
 * from the lockout by design — the card says so rather than leaving admins to discover it.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Globe,
  Loader2,
  LogIn,
  LogOut,
  Monitor,
  MonitorSmartphone,
  Network,
  RefreshCw,
  Save,
  ShieldAlert,
  Smartphone,
  Tablet,
  Users,
  Wrench
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger
} from "../../components/ui/alert-dialog";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Label } from "../../components/ui/label";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { toast } from "../../components/ui/toaster";
import {
  maintenanceApi,
  type MaintenanceOnlineSession,
  type MaintenanceOnlineUser,
  type MaintenancePhase
} from "../../services/api";
import { DateTimePicker, buildTimeSlots } from "../../components/ui/date-picker";
import { ServerHealthCard } from "./ServerHealthCard";
import { ServiceStatusPage } from "../../components/ServiceStatusPage";
import { ApiPerformancePanel } from "../../components/ApiPerformancePanel";
import { useAreaPoll } from "../../components/settings/settings-area";
import { EmptyState } from "../../components/ui/empty-state";

/** ISO from the API → the local "YYYY-MM-DDTHH:mm" the draft holds. Manual formatting because
 *  toISOString() would shift the wall-clock time to UTC — the admin picks times in THEIR clock.
 *  (The field is a DateTimePicker now; the draft keeps this shape because it splits cleanly on
 *  "T" into the picker's date and time halves.) */
function toLocalInputValue(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** The draft's local "YYYY-MM-DDTHH:mm" → ISO for the API. new Date() parses it as local time, so
 *  the instant is preserved exactly. */
function fromLocalInputValue(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Relative "when". Last-activity is always inside the 15-minute online window, so it only ever
 *  reaches the minutes branch — but a session's SIGN-IN can be up to 30 days old (see the Session
 *  model's expiry), and "43200 mins ago" is not an answer. */
function formatRelativeTime(iso: string | null): string {
  if (!iso) return "—";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  if (minutes === 0) return "just now";
  if (minutes === 1) return "1 min ago";
  if (minutes < 60) return `${minutes} mins ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

/** Form factor → icon. `unknown` gets its own generic glyph rather than borrowing the desktop
 *  one, so "we couldn't tell" never renders as a confident "this is a desktop". */
const DEVICE_ICON = {
  desktop: Monitor,
  mobile: Smartphone,
  tablet: Tablet,
  unknown: MonitorSmartphone
} as const;

/**
 * One session line: what it's running on, where from, when it started and when it was last active.
 * The IP is shown verbatim — an admin chasing a session needs the actual address — with private
 * ranges labelled, because on a LAN deployment EVERY address is a 192.168.x and an unlabelled
 * column of them tells the admin nothing.
 */
function SessionLine({ session }: { session: MaintenanceOnlineSession }) {
  const DeviceIcon = DEVICE_ICON[session.formFactor];
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="flex min-w-0 items-center gap-1.5">
        <DeviceIcon className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate font-medium text-foreground">{session.device}</span>
      </span>
      <span className="flex min-w-0 items-center gap-1.5">
        {session.ipIsPrivate ? <Network className="h-3.5 w-3.5 shrink-0" /> : <Globe className="h-3.5 w-3.5 shrink-0" />}
        <span className="truncate font-mono">{session.ipAddress ?? "Unknown IP"}</span>
        {session.ipIsPrivate && <span className="shrink-0">(local network)</span>}
      </span>
      <span className="flex items-center gap-1.5">
        <LogIn className="h-3.5 w-3.5 shrink-0" />
        <span className="tabular-nums">Signed in {formatRelativeTime(session.signedInAt)}</span>
      </span>
      <span className="tabular-nums">Active {formatRelativeTime(session.lastSeenAt)}</span>
    </div>
  );
}

/**
 * One person, with EVERY live session they have.
 *
 * WHY the extra sessions are never collapsed away: an admin opening this panel is often not asking
 * "how many people" but "why is that account also on a phone". The freshest session is always
 * visible; the rest are one click away rather than lost.
 */
function OnlineUserRow({ user }: { user: MaintenanceOnlineUser }) {
  const [expanded, setExpanded] = useState(false);
  const [freshest, ...others] = user.sessions;
  return (
    <li className="grid gap-2 px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{user.name}</p>
          <p className="truncate text-xs text-muted-foreground">{user.email}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {user.role === "SUPER_ADMIN" && <Badge variant="info">exempt</Badge>}
          <Badge variant="outline">{user.role.replace(/_/g, " ").toLowerCase()}</Badge>
          <span className="text-xs tabular-nums text-muted-foreground">{formatRelativeTime(user.lastSeenAt)}</span>
        </div>
      </div>

      {freshest && <SessionLine session={freshest} />}

      {others.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => setExpanded((open) => !open)}
            aria-expanded={expanded}
            className="flex w-fit items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            {user.sessions.length} devices
          </button>
          {expanded && (
            <div className="grid gap-1.5 border-l pl-3">
              {others.map((session) => (
                <SessionLine key={session.id} session={session} />
              ))}
            </div>
          )}
        </>
      )}
    </li>
  );
}

const PHASE_BADGE: Record<MaintenancePhase, { label: string; variant: "muted" | "info" | "destructive" | "warning" }> = {
  off: { label: "Off", variant: "muted" },
  scheduled: { label: "Scheduled", variant: "info" },
  active: { label: "ACTIVE — users locked out", variant: "destructive" },
  ended: { label: "Window ended", variant: "warning" }
};

/** Every half hour of the full day. Maintenance windows land at night as often as during it, so a
 *  9-to-6 slot list — the default — would make the most common window unselectable. */
const MAINTENANCE_SLOTS = buildTimeSlots("00:00", "23:30", 30);

/**
 * A local `YYYY-MM-DDTHH:mm` moved forward by one minute, or "" for an empty input.
 *
 * `DateTimePicker`'s floor is INCLUSIVE — the right default, since "no earlier than now" should
 * still allow now. The window's END needs an exclusive floor against its START, and one minute is
 * the smallest step the format can express. Built through `Date` rather than string arithmetic so
 * it rolls the hour, the day, the month and the year correctly.
 */
function oneMinuteAfter(local: string): string {
  if (!local) return "";
  const at = new Date(local);
  if (Number.isNaN(at.getTime())) return "";
  at.setMinutes(at.getMinutes() + 1);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

interface Draft {
  enabled: boolean;
  scheduledStartAt: string; // local "YYYY-MM-DDTHH:mm", "" = unset
  scheduledEndAt: string;
  message: string;
}

export function MaintenanceSettingsCard({ readOnly }: { readOnly: boolean }) {
  const queryClient = useQueryClient();
  const refetchInterval = useAreaPoll(30_000);
  const adminView = useQuery({
    queryKey: ["maintenance", "admin"],
    queryFn: maintenanceApi.admin,
    refetchInterval
  });

  /*
   * PLATFORM-MANAGED WINDOWS ARE READ-ONLY HERE, and the server enforces it (409
   * `MAINTENANCE_PLATFORM_MANAGED`) — these disabled controls are the courtesy, not the control.
   * The reason it has to be a lock rather than a convention: a deployment-wide window that any one
   * workspace can switch off is not a window. The tenant that clears it takes a live database into
   * the migration the window existed to protect, and nobody finds out until the restore.
   */
  const settings = adminView.data?.settings;
  const platformManaged = settings?.managedByPlatform === true && settings.enabled;
  const locked = readOnly || platformManaged;

  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    if (adminView.data && !draft) {
      setDraft({
        enabled: adminView.data.settings.enabled,
        scheduledStartAt: toLocalInputValue(adminView.data.settings.scheduledStartAt),
        scheduledEndAt: toLocalInputValue(adminView.data.settings.scheduledEndAt),
        message: adminView.data.settings.message ?? ""
      });
    }
    // `!draft` guard: the 30s auto-refetch must not clobber half-typed edits.
  }, [adminView.data, draft]);

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["maintenance", "admin"] });

  /** Local today (YYYY-MM-DD) — the earliest date either picker may offer. */
  /**
   * The current local moment, as the pickers' floor.
   *
   * Recomputed on every render rather than memoised, deliberately: it is a clock reading, and a
   * card left open for an hour would otherwise keep offering times that have since passed. The
   * server re-checks anyway (`updateMaintenanceSettings` refuses a new start in the past), so a
   * few seconds of drift is harmless — an hour of it is not.
   */
  const nowLocal = toLocalInputValue(new Date().toISOString());
  const todayLocal = nowLocal.split("T")[0];
  /**
   * A start in the past is refused for NEW/CHANGED starts only — an admin editing the end or
   * message of a window that is ALREADY RUNNING has a legitimately-past start, and telling
   * them their own active window is invalid would be absurd. Mirrors the server's rule.
   */
  const savedStart = toLocalInputValue(adminView.data?.settings.scheduledStartAt ?? null);
  const startInPast = Boolean(
    draft?.scheduledStartAt &&
      draft.scheduledStartAt !== savedStart &&
      new Date(draft.scheduledStartAt).getTime() < Date.now() - 60_000
  );

  const save = useMutation({
    mutationFn: () =>
      maintenanceApi.updateSettings({
        enabled: draft!.enabled,
        scheduledStartAt: fromLocalInputValue(draft!.scheduledStartAt),
        scheduledEndAt: fromLocalInputValue(draft!.scheduledEndAt),
        message: draft!.message.trim() || null
      }),
    onSuccess: (data) => {
      toast.success(
        data.settings.enabled
          ? data.phase === "active"
            ? "Maintenance mode is ACTIVE — users are now locked out"
            : "Maintenance window scheduled"
          : "Maintenance mode disabled"
      );
      setDraft(null); // re-seed from the fresh server copy
      void invalidate();
    },
    onError: (error: any) => {
      toast.error("Couldn't save", { description: error?.response?.data?.message ?? "Try again." });
    }
  });

  const notify = useMutation({
    mutationFn: maintenanceApi.notify,
    onSuccess: ({ notified }) => {
      toast.success(
        notified === 0
          ? "Nobody to notify — no non-admin users are online"
          : `Warned ${notified} online user${notified === 1 ? "" : "s"} (in-app + email)`
      );
    },
    onError: (error: any) => {
      toast.error("Couldn't send the warning", { description: error?.response?.data?.message ?? "Try again." });
    }
  });

  const forceLogout = useMutation({
    mutationFn: maintenanceApi.forceLogout,
    onSuccess: ({ revokedSessions }) => {
      toast.success(
        revokedSessions === 0
          ? "No active sessions to revoke"
          : `Signed out ${revokedSessions} session${revokedSessions === 1 ? "" : "s"}`
      );
      void invalidate();
    },
    onError: (error: any) => {
      toast.error("Couldn't force logout", { description: error?.response?.data?.message ?? "Try again." });
    }
  });

  if (adminView.isLoading || !draft) {
    return (
      <div className="grid gap-4">
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  const phase = adminView.data?.phase ?? "off";
  const online = adminView.data?.online ?? { count: 0, sessionCount: 0, users: [] };
  const badge = PHASE_BADGE[phase];
  const nonAdminOnline = online.users.filter((user) => user.role !== "SUPER_ADMIN").length;

  return (
    <div className="grid min-w-0 gap-4">
      {/* The schedule and the people it affects, side by side from xl up — deciding a window and
          checking who it would hit are one act, and stacking them meant the answer to "who's still
          in there?" was a full screen below the switch. min-w-0 on both cells so neither card's
          content can widen the page. */}
      <div className="grid min-w-0 gap-4 xl:grid-cols-2 xl:items-start">
      {/* ------------------------------- Schedule card ------------------------------- */}
      <Card className="min-w-0">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <Wrench className="h-5 w-5 text-warning" /> Maintenance mode
            </CardTitle>
            <Badge variant={badge.variant}>{badge.label}</Badge>
          </div>
          <CardDescription>
            While the window is active, everyone except super admins is locked out: active sessions get a
            maintenance screen, and new sign-ins are refused until it ends. Super admins stay signed in —
            someone has to do the maintenance.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {platformManaged && (
            <div role="status" className="flex min-w-0 items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4">
              <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-warning" />
              <div className="min-w-0 space-y-1">
                <p className="text-sm font-semibold text-foreground">
                  Scheduled by {settings?.managedByLabel ?? "platform operations"} — this window is managed for you
                </p>
                <p className="text-sm text-muted-foreground">
                  Planned maintenance for the whole deployment is co-ordinated centrally, so the schedule below is read-only until it lifts. It
                  clears automatically the moment platform operations release it — there is nothing to do here, and nothing to switch back on
                  afterwards. Super administrators keep full access throughout; everyone else sees the maintenance page.
                </p>
                <p className="text-sm text-muted-foreground">
                  Need it moved? Reply to the notice your administrators were emailed, quoting reference{" "}
                  <span className="font-mono text-xs text-foreground">{settings?.managedReference ?? "—"}</span>.
                </p>
              </div>
            </div>
          )}
          <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
            <div>
              <p className="font-medium">Enable maintenance window</p>
              <p className="text-sm text-muted-foreground">
                Requires a start and end time below. Enforcement begins at the start time — enabling ahead
                of time is safe and lets you warn people first.
              </p>
            </div>
            <Switch
              checked={draft.enabled}
              onCheckedChange={(checked) => setDraft({ ...draft, enabled: checked })}
              disabled={locked}
              aria-label="Enable maintenance window"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="maintenance-start">Window starts</Label>
              <DateTimePicker
                id="maintenance-start"
                date={draft.scheduledStartAt.split("T")[0] ?? ""}
                time={draft.scheduledStartAt.split("T")[1] ?? ""}
                onChange={({ date, time }) => setDraft({ ...draft, scheduledStartAt: date && time ? `${date}T${time}` : "" })}
                slots={MAINTENANCE_SLOTS}
                placeholder="Not scheduled"
                disabled={locked}
                minValue={todayLocal}
                // The calendar already refuses earlier DAYS; this refuses earlier times on today,
                // which is the same rule the server applies and the form previously let you break.
                minDateTime={nowLocal}
              />
              {startInPast && (
                <p className="text-xs text-destructive">
                  The window can't start in the past — pick the current time or later.
                </p>
              )}
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="maintenance-end">Window ends</Label>
              <DateTimePicker
                id="maintenance-end"
                minValue={draft.scheduledStartAt.split("T")[0] || todayLocal}
                date={draft.scheduledEndAt.split("T")[0] ?? ""}
                time={draft.scheduledEndAt.split("T")[1] ?? ""}
                onChange={({ date, time }) => setDraft({ ...draft, scheduledEndAt: date && time ? `${date}T${time}` : "" })}
                slots={MAINTENANCE_SLOTS}
                placeholder="Not scheduled"
                disabled={locked}
                // The end's floor is the START, not the clock — "must end after it starts" is the
                // server's other rule, and on the start's own day that makes every earlier slot
                // wrong. `oneMinuteAfter` makes the floor exclusive so the start's own slot is
                // blocked too: a window that ends when it begins is zero-length, which the server
                // refuses and nobody means.
                minDateTime={oneMinuteAfter(draft.scheduledStartAt) || nowLocal}
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="maintenance-message">Message to users (optional)</Label>
            <Textarea
              id="maintenance-message"
              placeholder="e.g. We're upgrading the database. Timesheets submitted before 6 PM are safe."
              value={draft.message}
              maxLength={500}
              rows={3}
              onChange={(event) => setDraft({ ...draft, message: event.target.value })}
              disabled={locked}
            />
            <p className="text-xs text-muted-foreground">
              Shown on the maintenance page and quoted in the warning email. {500 - draft.message.length}{" "}
              characters left.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <CalendarClock className="h-3.5 w-3.5" /> Times are in your local timezone.
            </p>
            {/* Client-side seatbelt on top of the server's 422: enabling without a full window
                can't even be SUBMITTED. Belt and braces after a stray automated click once
                managed to arm a window mid-test-suite. */}
            <Button
              onClick={() => save.mutate()}
              disabled={locked || save.isPending || startInPast || (draft.enabled && (!draft.scheduledStartAt || !draft.scheduledEndAt))}
              title={
                startInPast
                  ? "The window can't start in the past"
                  : draft.enabled && (!draft.scheduledStartAt || !draft.scheduledEndAt)
                    ? "Pick both a start and an end time first"
                    : undefined
              }
            >
              {save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
              Save maintenance settings
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* ------------------------------ Online users card ----------------------------- */}
      <Card className="min-w-0">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <Users className="h-5 w-5 text-primary" /> Who's online now
            </CardTitle>
            <div className="flex items-center gap-2">
              <Badge variant={online.count > 0 ? "success" : "muted"}>
                {online.count} online
              </Badge>
              <Button
                variant="outline"
                size="sm"
                onClick={() => adminView.refetch()}
                disabled={adminView.isFetching}
                aria-label="Refresh online users"
              >
                <RefreshCw className={`h-4 w-4 ${adminView.isFetching ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </div>
          <CardDescription>
            People with an authenticated request in the last 15 minutes. Warn them before the window, then
            force-log-out anyone still here. Auto-refreshes every 30 seconds.
            {/* The badge counts PEOPLE — the device total only earns a mention when the two differ,
                which is exactly the case an admin would otherwise misread. */}
            {online.sessionCount > online.count && (
              <> Across {online.sessionCount} devices — expand a row to see each one.</>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {online.users.length === 0 ? (
            <EmptyState compact title="Nobody is online right now" description="A good moment for maintenance." />
          ) : (
            <ul className="min-w-0 divide-y rounded-lg border">
              {online.users.map((user) => (
                <OnlineUserRow key={user.id} user={user} />
              ))}
            </ul>
          )}

          <div className="flex flex-wrap justify-end gap-3">
            {/* Warn first… */}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="outline" disabled={readOnly || notify.isPending}>
                  {notify.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Bell className="mr-2 h-4 w-4" />}
                  Notify online users
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Warn everyone who's online?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Sends an in-app notification and an email to the {nonAdminOnline} non-admin user
                    {nonAdminOnline === 1 ? "" : "s"} currently online, quoting the scheduled window and your
                    message. Requires the window to be enabled and scheduled first.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction onClick={() => notify.mutate()}>Send warning</AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>

            {/* …force-logout second. Destructive confirm: this signs out real people mid-work. */}
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button variant="destructive" disabled={readOnly || forceLogout.isPending}>
                  {forceLogout.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <LogOut className="mr-2 h-4 w-4" />}
                  Force log out all users
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Sign out every non-admin user?</AlertDialogTitle>
                  <AlertDialogDescription>
                    Revokes every active session except super admins' — people mid-edit lose unsaved work.
                    With maintenance active they'll land on the maintenance page; otherwise they can simply
                    sign back in. Consider sending the warning first.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    onClick={() => forceLogout.mutate()}
                  >
                    Force log out
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
        </CardContent>
      </Card>

      </div>

      {/* The two monitoring views pair from 2xl up: the box's vitals and the features' history
          answer sibling questions, and both are built to shrink (the status page's day squares are
          flex-1, the health card's tile grids re-column). Below 2xl there isn't room for two
          readable columns of tiles, so they stack. */}
      <div className="grid min-w-0 gap-4 2xl:grid-cols-2 2xl:items-start">
        {/* Live vitals of the box the admin is about to take down / bring back. */}
        <div className="min-w-0">
          <ServerHealthCard />
        </div>

        {/* And the other half of the question: the box can be perfectly healthy while a feature is
            not. This one is per-feature and has a memory — "was it down on Tuesday" is the question
            the vitals panel above structurally cannot answer. */}
        <div className="min-w-0">
          <ServiceStatusPage />
        </div>
      </div>

      {/* The third question, which neither of the two above can reach: not "is it up" but "why was
          it SLOW, when, and on which server". That needs per-request measurement rather than a
          five-minute probe. */}
      <ApiPerformancePanel />
    </div>
  );
}
