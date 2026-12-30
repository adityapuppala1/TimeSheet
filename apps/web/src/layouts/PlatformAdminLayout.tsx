/**
 * The `/platform-admin` console shell.
 *
 * REBUILT ON THE THEME TOKENS (3.12.0). The first version hard-coded a slate/amber dark palette so
 * an operator could never mistake the console for a workspace. That guarantee is kept — the amber
 * brand band across the top of the sidebar, the amber mark, the "Control plane" label — but the
 * surfaces now follow the same light/dark toggle as everything else, and the toggle lives here.
 * A console that ignores the theme the operator chose everywhere else reads as broken, not as
 * distinct.
 *
 * Grouped navigation, unlike the first three-item version: ten destinations do need wayfinding.
 * Tenants (organizations, tiers, analytics), Growth (retention, emails, feedback), Operations
 * (monitoring, maintenance, backups), Platform (settings) — the order an operator's day runs in.
 * Operations is its own group rather than more items under Platform because those three are what
 * somebody opens when something is wrong, and a group you reach for under pressure should not be
 * mixed in with the one you reach for once a quarter.
 *
 * THE SHELL OWNS THE GEOMETRY. The sidebar is a hard 16rem column and the content column clips its
 * own horizontal overflow, so a page can never widen the shell: anything wide scrolls inside its
 * own box (`ConsoleTable` in the console kit), which is the repo's rule everywhere. `<main>` sets
 * the one padding scale and the one measure the ten pages share; a page that sets its own is a
 * bug. Read the AccountFooter and column comments below before "simplifying" a `min-w-0` away —
 * each one is load-bearing and each one is there because something visibly broke without it.
 */
import { Activity, AtSign, Banknote, BarChart3, BellRing, Building2, Command, DatabaseBackup, GitPullRequestArrow, Handshake, HeartHandshake, KeyRound, LayoutDashboard, LogOut, Mails, Menu, MessageSquareHeart, Radio, Settings2, ShieldAlert, Scale, ShieldCheck, SlidersHorizontal, UserPlus, UsersRound } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Link, NavLink, Outlet, useNavigate } from "react-router";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { PlatformReasonPrompt } from "../components/PlatformReasonPrompt";
import { AnimatedThemeToggler } from "../components/ui/animated-theme-toggler";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../components/ui/sheet";
/* The shell's own primary buttons come from the console's kit for the same reason the pages' do:
   one amber, defined once. It is the only thing this layout takes from the pages directory. */
import { PRIMARY_BTN } from "../pages/platform-admin/console-ui";
/* The console's own palette, NOT the tenant one — see its header for why the two are separate
   components rather than one parameterised over "which store". */
import { ConsoleCommandPalette, useConsolePaletteHotkey } from "../pages/platform-admin/console-command-palette";
import { platformAdminAuthApi, registerPlatformAccountGateHandler, registerPlatformSessionEndedHandler } from "../services/platform-admin-api";
import { usePlatformAdminAuthStore } from "../store/platform-admin-auth";
import { consoleAccountGate, shouldNagForMfa } from "../lib/platform-console";
import { cn } from "../lib/utils";

export interface ConsoleNavItem {
  to: string;
  label: string;
  icon: typeof Building2;
  end?: boolean;
  ownerOnly?: true;
}

/**
 * `ownerOnly` mirrors the `RequirePlatformRole` guard on the same route in App.tsx. It HIDES a
 * destination rather than enforcing anything — the guard and the server do the enforcing — but an
 * operator should not be shown a door that answers 403.
 *
 * EXPORTED SINCE 5.0.0 because the command palette navigates to the same fifteen places. A palette
 * with its own hand-kept copy of this list is a palette that is missing the page added last week,
 * and the person who notices is the operator who went looking for it under pressure.
 */
export const CONSOLE_NAV: Array<{ heading?: string; items: ConsoleNavItem[] }> = [
  { items: [{ to: "/platform-admin", label: "Overview", icon: LayoutDashboard, end: true }] },
  {
    heading: "Tenants",
    items: [
      { to: "/platform-admin/organizations", label: "Organizations", icon: Building2 },
      { to: "/platform-admin/company-domains", label: "Company domains", icon: AtSign },
      { to: "/platform-admin/plan-tiers", label: "Plan tiers", icon: SlidersHorizontal },
      { to: "/platform-admin/payroll-rules", label: "Legal rules", icon: Scale },
      { to: "/platform-admin/analytics", label: "Analytics", icon: BarChart3 },
      { to: "/platform-admin/revenue", label: "Revenue", icon: Banknote }
    ]
  },
  {
    heading: "Growth",
    items: [
      { to: "/platform-admin/signups", label: "Signups", icon: UserPlus },
      { to: "/platform-admin/retention", label: "Trial retention", icon: HeartHandshake },
      { to: "/platform-admin/emails", label: "Platform emails", icon: Mails },
      { to: "/platform-admin/feedback", label: "Feedback", icon: MessageSquareHeart },
      { to: "/platform-admin/sales-leads", label: "Sales leads", icon: Handshake }
    ]
  },
  {
    heading: "Operations",
    items: [
      /* First in the group, above Monitoring, deliberately: Monitoring answers "how is this
         workspace", Alerts answers "is anything wrong anywhere" — which is the question somebody
         opening this group under pressure actually has. */
      { to: "/platform-admin/alerts", label: "Alerts", icon: BellRing },
      { to: "/platform-admin/monitoring", label: "Monitoring", icon: Activity },
      { to: "/platform-admin/maintenance", label: "Maintenance", icon: Radio },
      { to: "/platform-admin/backups", label: "Backups", icon: DatabaseBackup }
    ]
  },
  {
    heading: "Platform",
    items: [
      { to: "/platform-admin/approvals", label: "Approvals", icon: GitPullRequestArrow },
      { to: "/platform-admin/access", label: "Access", icon: UsersRound, ownerOnly: true },
      { to: "/platform-admin/settings", label: "Settings", icon: Settings2 }
    ]
  }
];

function BrandMark({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn("flex min-w-0 items-center gap-2.5", !compact && "px-2")}>
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground shadow-xs">
        <ShieldCheck className="h-4 w-4" />
      </span>
      <div className="min-w-0 leading-tight">
        <p className="truncate text-sm font-black text-foreground">Platform Admin</p>
        <p className="truncate font-mono text-[10px] uppercase tracking-[0.14em] text-muted-foreground">Control plane</p>
      </div>
    </div>
  );
}

function NavList({ onNavigate }: { onNavigate?: () => void }) {
  const isOwner = usePlatformAdminAuthStore((s) => s.admin?.role) === "OWNER";
  return (
    /* `grid-cols-1`, not a bare `grid`: an implicit auto track is sized by its widest item and will
       happily grow past a fixed-width sidebar. `repeat(1, minmax(0, 1fr))` gives the track a zero
       floor, which is what lets the labels inside truncate instead of pushing the column open. */
    <nav className="grid min-w-0 grid-cols-1 gap-4">
      {CONSOLE_NAV.map((group, i) => (
        <div key={group.heading ?? i} className="grid min-w-0 grid-cols-1 gap-1">
          {group.heading && <p className="px-3 pb-1 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{group.heading}</p>}
          {group.items.filter((item) => !item.ownerOnly || isOwner).map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              onClick={onNavigate}
              className={({ isActive }) =>
                cn(
                  "group relative flex min-w-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
                  isActive && "bg-accent/12 text-foreground"
                )
              }
            >
              {({ isActive }) => (
                <>
                  <span className={cn("absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-accent transition-opacity", isActive ? "opacity-100" : "opacity-0")} />
                  <Icon className={cn("h-4 w-4 shrink-0 transition-colors", isActive ? "text-accent" : "group-hover:text-foreground")} />
                  <span className="truncate">{label}</span>
                </>
              )}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

function AccountFooter({ email, name, role, onLogout, onChangePassword }: { email?: string; name?: string; role?: string; onLogout: () => void; onChangePassword: () => void }) {
  const initials = (name ?? email ?? "?")
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join("");
  return (
    /*
     * WHY `grid-cols-1` and `min-w-0` everywhere here: this footer used to burst out of the 16rem
     * aside and paint its two buttons over the page. The culprit was the identity row — the email
     * is `truncate`d, but `truncate` includes `white-space: nowrap`, and a nowrap string still
     * reports its full width as the row's intrinsic minimum. A bare `grid` sizes its implicit
     * track from that minimum, the track grew to the width of the address, and the buttons (which
     * stretch to the track) went with it. `grid-cols-1` is `repeat(1, minmax(0, 1fr))` — a track
     * with a zero floor — so the ellipsis can finally do its job. `w-full`/`min-w-0` on the
     * children keep the same promise if this block is ever moved somewhere less forgiving.
     */
    <div className="mt-auto grid w-full min-w-0 grid-cols-1 gap-2 border-t border-border pt-4">
      <div className="flex w-full min-w-0 items-center gap-2.5 px-1">
        <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent/15 font-mono text-xs font-bold text-accent">{initials}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-foreground">{name ?? "Platform admin"}</p>
          {/* The role, always in view. An operator who does not know which one they hold reads
              every 403 as a bug in the console rather than as the policy working. */}
          <p className="truncate text-xs text-muted-foreground" title={email}>
            {role ? <span className="font-mono uppercase tracking-wide text-accent">{role.replace("_", " ")}</span> : null}
            {role ? " · " : ""}
            {email}
          </p>
        </div>
        <AnimatedThemeToggler className="shrink-0" />
      </div>
      <Button variant="outline" size="sm" className="w-full min-w-0 justify-start gap-2" onClick={onChangePassword}>
        <KeyRound className="h-4 w-4 shrink-0" />
        <span className="truncate">Change password</span>
      </Button>
      <Button variant="outline" size="sm" className="w-full min-w-0 justify-start gap-2" onClick={onLogout}>
        <LogOut className="h-4 w-4 shrink-0" />
        <span className="truncate">Sign out</span>
      </Button>
    </div>
  );
}

/**
 * Shown only while the signed-in platform admin still verifies against the password the control
 * seed ships with. A banner and not a gate, for the reason written on the tenant PasswordChangeBanner:
 * a modal that blocks work gets defeated with "…1" appended; a persistent reminder gets a real password.
 */
function SeededPasswordBanner({ onChangePassword }: { onChangePassword: () => void }) {
  return (
    /* Stacks on a phone — sentence, then button — rather than letting `flex-wrap` drop a stray
       button under a ragged three-line paragraph. The icon aligns to the first line, not to the
       middle of a wrapped block, which is where a centred icon ends up once the text wraps. */
    <div role="alert" className="flex flex-col gap-2 border-b border-warning/40 bg-warning/10 px-4 py-2.5 text-sm text-foreground sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:py-2">
      <p className="flex min-w-0 items-start gap-2 sm:items-center">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning sm:mt-0" />
        <span className="min-w-0">
          This console is still using the <span className="font-semibold">seeded bootstrap password</span> — it is printed in the repository. Change it before anyone else finds it.
        </span>
      </p>
      <Button size="sm" className={cn(PRIMARY_BTN, "shrink-0 self-start sm:self-auto")} onClick={onChangePassword}>
        Change it now
      </Button>
    </div>
  );
}

/**
 * The password change itself, shared by the dialog (an operator who chose to rotate) and the
 * rotation gate below (an operator the server will not admit until they do). One form, so the two
 * can never disagree about the rules.
 */
/**
 * The nag for an operator with no second factor whom the deployment does NOT force to enrol — a
 * role PLATFORM_ADMIN_REQUIRE_MFA does not cover, or a deployment that switched it off. The audit
 * found the comments promising a console-wide nag while the only reminder lived on the Settings
 * page itself, which is the one page an operator who has not thought about it never opens.
 */
function MfaNagBanner() {
  return (
    <aside aria-label="Two-factor reminder" className="flex flex-col gap-2 border-b border-warning/40 bg-warning/10 px-4 py-2.5 text-sm text-foreground sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:py-2">
      <p className="flex min-w-0 items-start gap-2 sm:items-center">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning sm:mt-0" />
        <span className="min-w-0">
          This account has <span className="font-semibold">no second factor</span>. A leaked password alone opens a console that can reach every customer.
        </span>
      </p>
      <Button asChild size="sm" className={cn(PRIMARY_BTN, "shrink-0 self-start sm:self-auto")}>
        <Link to="/platform-admin/settings?tab=security">Set one up</Link>
      </Button>
    </aside>
  );
}

/**
 * What the console shows instead of a page while PLATFORM_ADMIN_REQUIRE_MFA keeps an unenrolled
 * OWNER/OPERATOR at the door (H4). The server already answers everything else with 403
 * MFA_ENROLMENT_REQUIRED; this is the enrolment card itself, loaded lazily because it lives on the
 * Settings page and the shell should not pull a whole page into its own bundle.
 */
const GatedSecondFactorCard = lazy(() => import("../pages/platform-admin/Settings").then((m) => ({ default: m.SecondFactorCard })));

function MfaEnrolmentGate() {
  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4">
      <div className="grid gap-1.5 rounded-xl border border-warning/40 bg-warning/10 p-4">
        <p className="flex items-center gap-2 font-semibold text-foreground">
          <ShieldAlert className="h-4 w-4 shrink-0 text-warning" />
          Set up two-factor authentication to continue
        </p>
        <p className="text-sm text-muted-foreground">
          This deployment requires a second factor for owners and operators — the roles that can delete or restore a workspace. The console opens as soon as it is on.
        </p>
      </div>
      <Suspense fallback={null}>
        <GatedSecondFactorCard gate />
      </Suspense>
    </div>
  );
}

function ChangePasswordForm({ onDone, onCancel }: { onDone: () => void; onCancel?: () => void }) {
  const admin = usePlatformAdminAuthStore((s) => s.admin);
  const setAdmin = usePlatformAdminAuthStore((s) => s.setAdmin);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");

  const mutation = useMutation({
    mutationFn: () => platformAdminAuthApi.changePassword(current, next),
    onSuccess: (result) => {
      // Clearing `mustChangePassword` here is what lifts the gate in the layout; the server has
      // already cleared it on the row.
      if (admin) setAdmin({ ...admin, usingSeededPassword: false, mustChangePassword: false });
      toast.success(result.otherSessionsRevoked > 0 ? `Password changed. ${result.otherSessionsRevoked} other session${result.otherSessionsRevoked === 1 ? "" : "s"} signed out.` : "Password changed.");
      setCurrent("");
      setNext("");
      setConfirm("");
      onDone();
    },
    onError: (error: unknown) => {
      const message = (error as { response?: { data?: { message?: string } } })?.response?.data?.message;
      toast.error(message ?? "Could not change the password.");
    }
  });

  const mismatch = confirm.length > 0 && next !== confirm;
  const canSubmit = current.length >= 8 && next.length >= 12 && next === confirm && !mutation.isPending;

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSubmit) mutation.mutate();
      }}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="pa-current">Current password</Label>
        <Input id="pa-current" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="pa-next">New password</Label>
        <Input id="pa-next" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
        <p className="text-xs text-muted-foreground">At least 12 characters. This account can reach every tenant — treat it like the root of the platform.</p>
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="pa-confirm">Confirm new password</Label>
        <Input id="pa-confirm" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch || undefined} />
        {mismatch && <p className="text-xs text-destructive">The two passwords do not match.</p>}
      </div>
      <DialogFooter>
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button type="submit" disabled={!canSubmit} className={PRIMARY_BTN}>
          {mutation.isPending ? "Changing…" : "Change password"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function ChangePasswordDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change your password</DialogTitle>
          <DialogDescription>Every other session of this console is signed out when it changes. This one stays.</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so closing the dialog discards whatever was typed. */}
        {open && <ChangePasswordForm onDone={() => onOpenChange(false)} onCancel={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

/**
 * What the console shows INSTEAD of a page while the server's rotation gate is up (C1). The API
 * already refuses every console route but the operator's own `/auth/*` with 403
 * PASSWORD_ROTATION_REQUIRED; this is the same decision made visible, so the operator meets a form
 * rather than a screen of errors. Not dismissable: there is nothing behind it they could use.
 */
function PasswordRotationGate() {
  return (
    <div className="mx-auto grid w-full max-w-lg gap-4 rounded-xl border border-warning/40 bg-card p-5 sm:p-6">
      <div className="grid gap-1.5">
        <p className="flex items-center gap-2 font-semibold text-foreground">
          <ShieldAlert className="h-4 w-4 shrink-0 text-warning" />
          Choose your own password first
        </p>
        <p className="text-sm text-muted-foreground">
          This account is still on a password somebody else issued — a generated bootstrap password, or a temporary one from whoever approved your account. The console opens once you replace it.
        </p>
      </div>
      <ChangePasswordForm onDone={() => undefined} />
    </div>
  );
}

export function PlatformAdminLayout() {
  const navigate = useNavigate();
  const admin = usePlatformAdminAuthStore((s) => s.admin);
  const logout = usePlatformAdminAuthStore((s) => s.logout);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const handleLogout = async () => {
    await platformAdminAuthApi.logout().catch(() => undefined);
    logout();
    void navigate("/platform-admin/login");
  };

  // `useCallback`, because the hotkey hook subscribes to `window` in an effect keyed on this
  // function — a new identity every render would tear down and re-add the listener on each one.
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  useConsolePaletteHotkey(openPalette);

  const gate = consoleAccountGate(admin);
  // A gate the store did not know about — set on the server while this tab was open — arrives as a
  // 403 on whatever the page asked for. Re-reading the account turns that into the gate's own form.
  const setAdmin = usePlatformAdminAuthStore((s) => s.setAdmin);
  useEffect(() => {
    registerPlatformAccountGateHandler(() => {
      platformAdminAuthApi.me().then(setAdmin).catch(() => undefined);
    });
    return () => registerPlatformAccountGateHandler(null);
  }, [setAdmin]);
  // The console's idle and absolute limits (M5) end sessions on the server; when a refresh is
  // refused, sign out here too so the operator lands on the sign-in page instead of a dead console.
  useEffect(() => {
    registerPlatformSessionEndedHandler((message) => {
      logout();
      toast.info(message ?? "Your console session ended. Sign in again.");
      void navigate("/platform-admin/login");
    });
    return () => registerPlatformSessionEndedHandler(null);
  }, [logout, navigate]);

  const openPassword = () => {
    setDrawerOpen(false);
    setPasswordOpen(true);
  };

  return (
    <div className="flex min-h-screen bg-background text-foreground">
      {/* Mounted in the shell rather than on each page: it answers the async request interceptor in
          services/platform-admin-api.ts, which can fire from anywhere in the console. See the
          component's header for why the prompt is global. */}
      <PlatformReasonPrompt />
      {/* Mounted in the shell, like the reason prompt, because Cmd-K has to work on every page and
          a per-page copy is fifteen chances to forget one. */}
      <ConsoleCommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} onSignOut={handleLogout} />
      {/* A strict 16rem column: fixed basis, never grows, never shrinks, and `overflow-x-clip` as
          the backstop so nothing inside can ever paint over the page again. `clip` and not
          `hidden` — `hidden` would turn the aside into a scroll container. */}
      <aside className="hidden w-64 min-w-0 shrink-0 grow-0 flex-col overflow-x-clip border-r border-border bg-card lg:flex">
        {/* The amber band: the one thing that says "this is the control plane" in both themes. */}
        <div className="h-1 w-full bg-linear-to-r from-accent via-accent/70 to-accent/20" aria-hidden />
        <div className="flex min-w-0 flex-1 flex-col gap-6 p-4">
          <BrandMark />
          {/* A palette nobody knows about is not a feature. This is the discovery affordance, shaped
              like the search field it opens rather than like a button, which is the convention every
              application with a Cmd-K palette has settled on. */}
          <button
            type="button"
            onClick={openPalette}
            className="focus-ring -mt-2 flex min-w-0 items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-left text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Command className="h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Jump to…</span>
            <kbd className="shrink-0 rounded border border-border bg-background px-1.5 py-0.5 font-mono text-[10px]">⌘K</kbd>
          </button>
          <NavList />
          <AccountFooter email={admin?.email} name={admin?.name} role={admin?.role} onLogout={handleLogout} onChangePassword={openPassword} />
        </div>
      </aside>

      {/* `overflow-x-clip`, not `overflow-x-hidden`: hidden on one axis makes the other `auto`, which
          would make this column a scroll container and quietly kill the sticky mobile header above.
          `clip` contains a stray-wide child without creating one — the same trick `body` uses.
          Wide content is still expected to scroll inside its own box (see `ConsoleTable`). */}
      <div className="flex min-w-0 flex-1 flex-col overflow-x-clip">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-background/85 px-4 backdrop-blur-xl lg:hidden">
          <Button variant="ghost" size="icon" onClick={() => setDrawerOpen(true)} aria-label="Menu">
            <Menu className="h-5 w-5" />
          </Button>
          <BrandMark compact />
          <div className="ml-auto">
            <AnimatedThemeToggler />
          </div>
        </header>

        {admin?.usingSeededPassword && <SeededPasswordBanner onChangePassword={openPassword} />}
        {shouldNagForMfa(admin) && <MfaNagBanner />}

        {/* One padding scale for the whole console — 1rem / 1.5rem / 2rem, tracking the same
            breakpoints the page kit uses — and one measure, so a page never sets its own. */}
        <main className="min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
          <div className="mx-auto w-full min-w-0 max-w-[1400px]">
            {gate === "rotation" && <PasswordRotationGate />}
            {gate === "mfa" && <MfaEnrolmentGate />}
            {gate === null && <Outlet />}
          </div>
        </main>
      </div>

      <Sheet open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent side="left" className="flex w-72 min-w-0 max-w-[85vw] flex-col overflow-y-auto">
          <SheetTitle className="sr-only">Platform admin navigation</SheetTitle>
          <SheetDescription className="sr-only">Links to the platform administration console.</SheetDescription>
          <BrandMark />
          <div className="mt-6">
            <NavList onNavigate={() => setDrawerOpen(false)} />
          </div>
          <AccountFooter email={admin?.email} name={admin?.name} role={admin?.role} onLogout={handleLogout} onChangePassword={openPassword} />
        </SheetContent>
      </Sheet>

      <ChangePasswordDialog open={passwordOpen} onOpenChange={setPasswordOpen} />
    </div>
  );
}
