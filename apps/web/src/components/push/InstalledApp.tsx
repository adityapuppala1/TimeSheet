/**
 * WHAT: everything the installed app does in the background of the page: the service worker, this browser's subscription, and the workspace's name and icon for
 * the home screen of an iPhone. Mounted once in App.tsx; draws nothing.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { keepInStep } from "../../lib/pwa/push";
import { obeyTheSwitch, onOpenFromWorker, startWorker } from "../../lib/pwa/worker";
import { runInBackground } from "../../lib/run-in-background";
import { apiUrl, brandingApi } from "../../services/api";
import { PUSH_KEY } from "../../services/push-api";
import { useAuthStore } from "../../store/auth";

export function InstalledApp({ go }: Readonly<{ go: (path: string) => void }>) {
  const userId = useAuthStore((s) => s.user?.id);
  const queryClient = useQueryClient();
  // Asked by the sign-in page and the menu. This one only listens.
  const branding = useQuery({ queryKey: ["branding"], queryFn: brandingApi.get, staleTime: Infinity, enabled: false }).data;

  useEffect(() => runInBackground(obeyTheSwitch()), []);
  useEffect(() => onOpenFromWorker(go), [go]);
  useEffect(() => {
    if (!userId) return;
    runInBackground(
      startWorker()
        .then(() => keepInStep(userId))
        // Not reached: the next start tries again. Until then the server decides who gets a push.
        .catch(() => undefined)
        .then(() => queryClient.invalidateQueries({ queryKey: PUSH_KEY }))
    );
  }, [userId, queryClient]);
  // Chrome and Edge read the manifest. An iPhone reads these two when somebody adds the page to the home screen.
  useEffect(() => {
    if (!branding) return;
    if (branding.displayName) document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute("content", branding.displayName);
    if (branding.hasLogo) document.querySelector('link[rel="apple-touch-icon"]')?.setAttribute("href", apiUrl("/app/icon/apple-180"));
  }, [branding]);
  return null;
}
