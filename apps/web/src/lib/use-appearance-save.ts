/**
 * Saving the person's own appearance, shared by the profile and the look sheet of the phone Home. The screen changes first; the profile
 * is told after.
 */
import type { AppearancePreference, PhoneLook } from "@timesheet/shared";
import { useMutation } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "../components/ui/toaster";
import { authApi } from "../services/api";
import { useAuthStore } from "../store/auth";
import { applyMode, currentAccent, currentDensity, currentMode, type ThemeMode } from "./theme";

export function useSaveAppearance() {
  const turn = useRef(0);
  const save = useMutation({
    // One after the other, and only the answer to the last one counts: an earlier answer still has the choice before.
    scope: { id: "appearance" },
    onMutate: () => ({ turn: ++turn.current }),
    mutationFn: (appearance: AppearancePreference) => authApi.updateProfile({ appearance }),
    onSuccess: (updated, _sent, mine) => {
      if (mine.turn === turn.current) useAuthStore.getState().setUser(updated);
    },
    onError: (err: unknown) =>
      toast.error("Applied here, but not saved to your profile", {
        description: (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? "It will not follow you to another device until it saves."
      })
  });

  const choose = (appearance: AppearancePreference) => {
    // What is on the screen, not what was saved: setUser paints it, and an accent chosen a moment ago may still be on its way.
    const { user, setUser } = useAuthStore.getState();
    if (user) setUser({ ...user, appearance });
    save.mutate(appearance);
  };

  const chooseLook = (look: PhoneLook) => choose({ mode: currentMode(), accent: currentAccent(), density: currentDensity(), look });
  const chooseMode = (mode: ThemeMode) => {
    applyMode(mode);
    choose({ mode, accent: currentAccent(), density: currentDensity(), look: useAuthStore.getState().user?.appearance?.look });
  };

  return { save, chooseLook, chooseMode };
}
