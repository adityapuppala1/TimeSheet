/** WHAT: Workspace settings, Branding tab: the weather on Home, on or off. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CloudSun } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { sayError } from "../../lib/buddy/errors";
import { runInBackground } from "../../lib/run-in-background";
import { weatherApi } from "../../services/weather-api";
import { useAuthStore } from "../../store/auth";

const KEY = ["weather", "settings"];
export function WeatherCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: weatherApi.settings, retry: false });
  const [busy, setBusy] = useState(false);
  // `busy` is drawn a moment later. The second press of a double click can come before that.
  const working = useRef(false);
  const view = query.data;
  // "Set up the weather" on Home leads here (#weather).
  const card = useRef<HTMLDivElement>(null);
  const loaded = Boolean(view);
  useEffect(() => {
    if (loaded && window.location.hash === "#weather") card.current?.scrollIntoView?.({ block: "start" });
  }, [loaded]);

  const save = (enabled: boolean) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    runInBackground(
      weatherApi
        .saveSettings({ enabled })
        .then((saved) => {
          queryClient.setQueryData(KEY, saved);
          // This person's own Home follows at once. Everybody else's does the next time they open the app.
          const { user, setUser } = useAuthStore.getState();
          if (user) setUser({ ...user, weather: saved.enabled });
        })
        .catch((error: unknown) => toast.error(sayError(error, "The weather setting could not be saved.")))
        .finally(() => {
          working.current = false;
          setBusy(false);
        })
    );
  };

  return (
    <Card ref={card} id="weather" className="scroll-mt-20">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CloudSun className="h-4 w-4 text-primary" aria-hidden="true" />
          Weather on Home
        </CardTitle>
        <CardDescription>The weather where each person is, on Home on computers and on phones, with a line when rain is expected as their shift ends, or a storm or great heat.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-5">
        {query.isLoading && <Skeleton className="h-11 w-full" />}
        {query.isError && (
          <div role="alert" className="grid justify-items-start gap-2 text-sm">
            <p>{sayError(query.error, "This setting could not be loaded.")}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(query.refetch())}>Try again</Button>
          </div>
        )}
        {view && (
          <>
            <label className="flex min-h-[52px] cursor-pointer items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">Show the weather</span>
                <span className="block text-sm text-muted-foreground">
                  Each person's browser or phone asks them whether it may give their position. This server gets it rounded to about 1 km, asks a weather service about the area around it, without a name, and
                  stores it nowhere. Without a position it looks up a rough city from their internet address at GeoJS.
                </span>
              </span>
              <Switch checked={view.enabled} aria-disabled={busy} onCheckedChange={save} aria-label="Show the weather on Home" />
            </label>
            <p className="text-sm text-muted-foreground">
              There is nothing to set up. The forecast covers the whole world and comes from the Norwegian Meteorological Institute, free for business use, or from Open-Meteo if whoever runs this server entered the key of a plan there. The weather details name the source.
            </p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
