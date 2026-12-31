/**
 * WHAT: the welcome of the phone design, at most once a day per person on this device. It says only what is already known: a greeting, the
 * date and the hour (the ring fills with the day). The very first time it also offers the two looks, saved as the profile saves them.
 * WHO mounts it: the signed-in shell, after PunchInController. It decides by itself whether to show, and waits behind everything that must
 * be done first: password change, two-step setup, account setup, punch-in, policies to accept and the first-day tour. This part is small;
 * the scene itself (WelcomeScene.tsx) is fetched only when it is due.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthUser } from "@timesheet/shared";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router";
import { isMfaSetupRequired, isPasswordChangeRequired } from "../../../lib/password-change-gate";
import { usePhoneFrame } from "../../../lib/phone-look";
import { usePunchInGate } from "../../../lib/punch-in-gate";
import { useHrmsStatus } from "../../../lib/use-hrms";
import { authApi } from "../../../services/api";
import { hrMyPoliciesKey, hrPoliciesApi } from "../../../services/hr-api";
import { useAuthStore } from "../../../store/auth";
import { localDateKey } from "../../../lib/local-day";
import { runInBackground } from "../../../lib/run-in-background";
import { fetchGlobe } from "../globe/PhoneGlobe";
import { useFacePromptDue } from "../../FaceModelUpgradePrompt";
import { shouldAutoStartTour, useTourController } from "../../ProductTour";
import { quietLazy } from "../objects/quiet-lazy";
import { markWelcome, opensHome, welcomeDue, whenQuiet } from "./welcome";
import type { WelcomeProps } from "./WelcomeScene";

/** How long the opening waits for a quiet moment before the finished picture is shown instead. */
const OPENING_WAITS_MS = 600;

const WelcomeScene = quietLazy<WelcomeProps>(() => import("./WelcomeScene").then((m) => m.default));

/** Whether something that must come first is still in the way. Unknown counts as in the way. */
function useMustWait(user: AuthUser | undefined, pathname: string): boolean {
  const hrms = useHrmsStatus();
  const punchHolds = usePunchInGate((s) => s.holdsOthers);
  const touring = useTourController().running;
  const facePrompt = useFacePromptDue(user?.id);
  // The same keys as the account-setup gate and the policy banner: nothing is asked twice.
  const setup = useQuery({ queryKey: ["auth", "onboarding-status"], queryFn: authApi.onboardingStatus, enabled: Boolean(user), staleTime: 3_000 });
  const withPolicies = hrms?.enabled.core === true;
  const policies = useQuery({ queryKey: hrMyPoliciesKey, queryFn: hrPoliciesApi.mine, enabled: withPolicies, staleTime: 5 * 60_000, retry: false });
  if (!user || isPasswordChangeRequired(user) || isMfaSetupRequired(user)) return true;
  if (punchHolds || touring || facePrompt || setup.isPending || setup.data?.blocked) return true;
  if (withPolicies && (policies.isPending || (policies.data?.pendingCount ?? 0) > 0)) return true;
  return shouldAutoStartTour(setup.data?.completedAt, pathname);
}

export function PhoneWelcome() {
  const framed = usePhoneFrame();
  const user = useAuthStore((s) => s.user);
  const { pathname, search, hash } = useLocation();
  // Where the app was opened. A link to another page never brings the welcome, also not later on the way to Home.
  const [fromHome] = useState(() => opensHome(pathname, search, hash));
  const waiting = useMustWait(user, pathname);
  const [shown, setShown] = useState<{ first: boolean; now: Date; enter: WelcomeProps["enter"] } | null>(null);
  const client = useQueryClient();
  const dueSince = useRef(0);
  const [closed, setClosed] = useState(false);
  const ready = framed && fromHome && !waiting && opensHome(pathname, search, hash);

  useEffect(() => {
    if (!ready || !user || shown) return;
    const now = new Date();
    const { due, first } = welcomeDue(user.id, localDateKey(now));
    if (!due) return;
    dueSince.current ||= performance.now();
    let called = false;
    let callOff = () => {};
    // Both drawings are here before anything moves.
    const fetched = Promise.all([WelcomeScene.preload(), fetchGlobe()]);
    runInBackground(
      fetched.then(() => {
        if (called) return;
        callOff = whenQuiet(
          () => client.isFetching() > 0,
          dueSince.current + OPENING_WAITS_MS,
          (quiet) => setShown({ first, now, enter: quiet ? "open" : "fade" })
        );
      })
    );
    return () => {
      called = true;
      callOff();
    };
  }, [ready, user, shown, client]);

  if (!shown || closed || !user || !framed || waiting) return null;
  return (
    <WelcomeScene
      user={user}
      now={shown.now}
      enter={shown.enter}
      offerLooks={shown.first && !user.phoneDesign?.fixed}
      // Marked only once it is on the screen: a scene that could not be fetched is still due.
      onShown={() => markWelcome(user.id, localDateKey(shown.now))}
      onClose={() => setClosed(true)}
    />
  );
}
