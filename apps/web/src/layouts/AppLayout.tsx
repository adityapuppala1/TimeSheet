/**
 * WHAT: the authenticated tenant-app shell — Sidebar + Topbar + routed page content, guarding
 * every child route behind a valid session.
 * WHY the `hydrated` check before the `user` check: `useAuthStore` starts with no user and
 * asynchronously tries to restore a session on load (access token lives in memory only, see
 * `store/auth.ts`) — redirecting to `/login` before that restore attempt finishes would bounce
 * an already-logged-in user on every page refresh.
 * WHO renders this: `App.tsx`, as the element for every `/app/*` route.
 */
import { useEffect } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { MaintenanceBanner } from "../components/MaintenanceBanner";
import { authApi } from "../services/api";
import { HrPolicyBanner } from "../components/HrPolicyBanner";
import { PasswordChangeBanner } from "../components/PasswordChangeBanner";
import { OnboardingGate } from "../components/OnboardingGate";
import { ForcedPasswordChange } from "../components/ForcedPasswordChange";
import { ForcedMfaSetup } from "../components/ForcedMfaSetup";
import { isMfaSetupRequired, isPasswordChangeRequired } from "../lib/password-change-gate";
import { FaceModelUpgradePrompt } from "../components/FaceModelUpgradePrompt";
import { HomeWidgetSync } from "../components/phone/widget/HomeWidgetSync";
import { PhoneWelcome } from "../components/phone/welcome/PhoneWelcome";
import { MissedPunchNudge, PunchInBanner, PunchInController } from "../components/PunchIn";
import { usePunchInGate } from "../lib/punch-in-gate";
import { SessionEndedDialog } from "../components/SessionEndedDialog";
import { MobileNav, Sidebar } from "../components/Sidebar";
import { Topbar } from "../components/Topbar";
import { AppLoader } from "../components/ui/app-loader";
import { ContextualAiPanel } from "../components/ContextualAiPanel";
import { useAuthStore } from "../store/auth";
import { NotForRole } from "../components/access/NotForRole";
import { moduleOpen, pageAllowed } from "../lib/module-access";
import { MODULE_REFUSED_EVENT } from "../services/api";
import { loginUrlFor } from "../utils/return-to";
import { PhonePage } from "../components/phone/PhonePage";
import { usePhoneFrame, usePhoneLook } from "../lib/phone-look";
import { barePath } from "../lib/phone-nav";
import { useRefusalsInView } from "../lib/phone-refusal";
import { BuddyHost } from "../components/buddy/BuddyShell";

/** The chat list and conversations; the Buddies page is an ordinary page. */
const isChatScreen = (path: string) => /^\/app\/chat(\/\d+)?\/?$/.test(path);

function spaceOf(path: string, phone: boolean): string {
  if (isChatScreen(path)) return "w-full";
  return phone ? "phone-body mx-auto w-full max-w-7xl" : "mx-auto w-full max-w-7xl p-4 pb-32 lg:p-6 lg:pb-6";
}

export function AppLayout() {
  const location = useLocation();
  const user = useAuthStore((s) => s.user);
  const hydrated = useAuthStore((s) => s.hydrated);
  const setUser = useAuthStore((s) => s.setUser);
  usePhoneLook(user);
  const phone = usePhoneFrame();
  useRefusalsInView(phone);
  // Punch-in holds the face-model prompt (and, in Topbar, the tour) while it is asking — see
  // lib/punch-in-gate.ts for the whole first-load order.
  const punchInHolds = usePunchInGate((s) => s.holdsOthers);

  // Timezone backfill: someone who never chose a timezone gets their DEVICE's zone recorded
  // once — detected in the browser, which is the only party that actually knows where the
  // person is. The server's own TZ says where the code runs, not where anyone lives, and using
  // it as a default mislabels every remote user. Silent and once; Profile lets them change it.
  useEffect(() => {
    // Not while held at the forced password change: the server refuses the write until it is done.
    if (!user || user.timezone || isPasswordChangeRequired(user)) return;
    const deviceTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!deviceTz) return;
    authApi
      .updateProfile({ timezone: deviceTz })
      .then(setUser)
      .catch(() => {
        /* next load retries; a missing timezone is not worth an error in anyone's way */
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per signed-in user
  }, [user?.id]);
  // A call was refused because this role has lost a module (somebody changed it while this tab was open): read the
  // session again, so the menu and the page follow.
  useEffect(() => {
    let last = 0;
    const refresh = () => {
      if (Date.now() - last < 10_000) return;
      last = Date.now();
      authApi
        .me()
        .then(setUser)
        .catch(() => {
          /* the next request says the same again */
        });
    };
    window.addEventListener(MODULE_REFUSED_EVENT, refresh);
    return () => window.removeEventListener(MODULE_REFUSED_EVENT, refresh);
  }, [setUser]);
  // The SAME loader the route-level Suspense fallback uses (App.tsx's PageShell). A page refresh
  // crosses both gates in turn — session hydration first, then the lazy route chunk — and when the
  // two looked different that read as the app loading twice. One loader, one message.
  if (!hydrated) return <AppLoader variant="screen" label="Loading secure workspace…" />;
  // Carries the destination so a deep link survives the round trip through sign-in.
  if (!user) return <Navigate to={loginUrlFor(location)} replace />;
  // A password an administrator set: the server serves nothing else until it is changed (security
  // audit #11), so the shell — every query of which would be refused — is not mounted at all. The
  // heartbeat stays, so a force-logout still reaches this tab.
  if (isPasswordChangeRequired(user)) {
    return (
      <>
        <ForcedPasswordChange />
        <SessionEndedDialog />
      </>
    );
  }
  // The workspace requires two-factor and this person has none: the server serves only the setup
  // routes (requireAuth's MFA_SETUP_REQUIRED), so the shell is not mounted — same as above.
  if (isMfaSetupRequired(user)) {
    return (
      <>
        <ForcedMfaSetup />
        <SessionEndedDialog />
      </>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="flex min-h-screen">
        <Sidebar />
        <main className={phone ? "phone-stage min-w-0 flex-1" : "min-w-0 flex-1"}>
          <Topbar />
          <MaintenanceBanner />
          <PasswordChangeBanner />
          <HrPolicyBanner />
          {/* These two pages of the phone design begin with today's punch themselves. */}
          {!(phone && ["/app", "/app/attendance"].includes(barePath(location.pathname)) && !location.search.includes("view=figures")) && (
            <>
              <PunchInBanner />
              <MissedPunchNudge />
            </>
          )}
          {/* pb-32 reserves clearance for MobileNav (fixed, ~56-60px) plus the floating AI button above it (<lg only) —
              without it the last ~56px of every page's content renders underneath the fixed
              bar on phone/tablet (e.g. a page-bottom submit button becomes unreachable). */}
          {/* The chat page takes the whole space, with its own scrolling. */}
          <PhonePage phone={phone} pull={!isChatScreen(location.pathname)} className={spaceOf(location.pathname, phone)}>
            {pageAllowed(user, `${location.pathname}${location.search}`) ? <Outlet /> : <NotForRole />}
          </PhonePage>
          {/* On a phone an open chat has the whole height; its own back button leads out. */}
          <div className={/^\/app\/chat\/\d+/.test(location.pathname) ? "max-sm:hidden" : "contents"}>
            <MobileNav />
          </div>
        </main>
      </div>
      <BuddyHost />
      {user.permissions.includes("tickets:view") && moduleOpen(user, "ai.ask") && <ContextualAiPanel key={`${user.id}:${user.role}`} />}
      {/* Overlays the shell rather than replacing it, for the same reason BackendHealthGate does:
          unmounting the app would destroy in-progress state, and the gate lifts on its own the
          moment the server says the requirements are met. */}
      <OnboardingGate />
      {/* Deliberately BELOW the gate: an unenrolled user is held by OnboardingGate and has no
          thin model to improve, so the two can never stack. Dismissible, never blocking. */}
      {/* Punch-in comes after onboarding (it says nothing while the gate is up) and before the
          face-model prompt, which waits while punch-in is asking. */}
      <PunchInController />
      <PhoneWelcome />
      <HomeWidgetSync />
      {!punchInHolds && <FaceModelUpgradePrompt />}
      {/* Heartbeat + "you've been signed out" dialog — how an admin's force-logout reaches
          this tab within seconds rather than on the next hard refresh. */}
      <SessionEndedDialog />
    </div>
  );
}
