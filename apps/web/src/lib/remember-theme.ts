import { toast } from "../components/ui/toaster";
import { authApi } from "../services/api";
import { useAuthStore } from "../store/auth";
import { currentAccent, currentDensity, type Theme } from "./theme";

/**
 * Save a quick theme switch (nav-bar toggle, command palette) to the signed-in person's profile.
 *
 * WHY: a saved profile appearance is re-adopted on every sign-in AND every reload (store/auth.ts →
 * adoptSavedAppearance), and it deliberately wins over localStorage. The toggle only wrote
 * localStorage, so someone whose profile said "dark" flipped to light, refreshed, and was put back
 * in dark. The Profile page saved both and so never showed it. Now every switch is a profile save.
 *
 * The theme is already applied here. Saves go one after the other and only the last answer counts, so
 * two quick switches cannot end with the first one. A failed save is said, because the next start would
 * put the saved theme back. No signed-in tenant user (login page, platform console) → nothing to save,
 * and nothing is sent.
 */
let queue: Promise<unknown> = Promise.resolve();
let turn = 0;

export function rememberTheme(mode: Theme): void {
  const { user, setUser } = useAuthStore.getState();
  if (!user) return;
  const appearance = { mode, accent: currentAccent(), density: currentDensity(), look: user.appearance?.look };
  const mine = ++turn;
  const send = () =>
    authApi
      .updateProfile({ appearance })
      .then((updated) => {
        if (mine === turn && useAuthStore.getState().user?.id === user.id) setUser(updated);
      })
      .catch(() => {
        if (mine === turn) toast.error("Applied here, but not saved to your profile", { description: "Choose it again when you are connected, or the old theme comes back the next time you open the app." });
      });
  queue = turn === 1 ? send() : queue.then(send);
}
