/** WHAT: Workspace settings, Branding tab: the weather on the phone Home, on or off, and where the office is. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { WeatherPlace, WeatherSettings, WeatherSettingsView } from "@timesheet/shared";
import { CloudSun } from "lucide-react";
import { useId, useRef, useState } from "react";
import { WeatherCredit } from "../../components/phone/weather";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Skeleton } from "../../components/ui/skeleton";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { sayError } from "../../lib/buddy/errors";
import { HR_SELECT_CLASS } from "../../components/people/hr-org-ui";
import { runInBackground } from "../../lib/run-in-background";
import { weatherApi } from "../../services/weather-api";
import { useAuthStore } from "../../store/auth";

const KEY = ["weather", "settings"];
type Draft = { latitude: string; longitude: string };
const draftOf = (place: WeatherPlace | null): Draft => ({ latitude: place ? String(place.latitude) : "", longitude: place ? String(place.longitude) : "" });

/** null: both empty. undefined: not a position. */
export function officeOf(draft: Draft): WeatherPlace | null | undefined {
  const [a, b] = [draft.latitude.trim(), draft.longitude.trim()];
  if (!a && !b) return null;
  const [latitude, longitude] = [Number(a), Number(b)];
  const good = a && b && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  return good ? { latitude, longitude } : undefined;
}

function Office({ view, busy, onSave }: Readonly<{ view: WeatherSettingsView; busy: boolean; onSave: (office: WeatherPlace | null) => void }>) {
  const id = useId();
  const [draft, setDraft] = useState(() => draftOf(view.office));
  const office = officeOf(draft);
  const saved = draftOf(view.office);
  const changed = draft.latitude !== saved.latitude || draft.longitude !== saved.longitude;
  const field = (name: keyof Draft, label: string) => (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={`${id}-${name}`}>{label}</Label>
      <Input id={`${id}-${name}`} inputMode="text" autoComplete="off" value={draft[name]} aria-invalid={office === undefined} aria-describedby={`${id}-help`} onChange={(e) => setDraft({ ...draft, [name]: e.target.value })} />
    </div>
  );
  return (
    <form
      className="grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (office !== undefined && !busy) onSave(office);
      }}
    >
      <div>
        <p className="text-sm font-medium">Where the office is</p>
        <p id={`${id}-help`} className="text-sm text-muted-foreground">For everybody without a work site of their own. It is kept rounded to about a kilometre.</p>
      </div>
      {view.sites.length > 0 && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-site`}>Take it from a work site</Label>
          <select
            id={`${id}-site`}
            className={HR_SELECT_CLASS}
            value=""
            onChange={(e) => {
              const site = view.sites.find((one) => one.id === e.target.value);
              if (site) setDraft(draftOf(site));
            }}
          >
            <option value="">Choose a work site</option>
            {view.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </div>
      )}
      <div className="grid gap-3 min-[420px]:grid-cols-2">
        {field("latitude", "Latitude")}
        {field("longitude", "Longitude")}
      </div>
      {office === undefined && <p role="alert" className="text-sm text-destructive">Give both numbers: a latitude from -90 to 90 and a longitude from -180 to 180.</p>}
      <Button type="submit" variant="outline" className="min-h-[44px] justify-self-start" aria-disabled={busy || !changed || office === undefined}>Save the place</Button>
    </form>
  );
}

export function WeatherCard() {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: KEY, queryFn: weatherApi.settings, retry: false });
  const phoneDesign = useAuthStore((s) => s.user?.phoneDesign?.enabled === true);
  const [busy, setBusy] = useState(false);
  // `busy` is drawn a moment later. The second press of a double click can come before that.
  const working = useRef(false);
  const view = query.data;

  const save = (change: Partial<WeatherSettings>) => {
    if (!view || working.current) return;
    working.current = true;
    setBusy(true);
    runInBackground(
      weatherApi
        .saveSettings({ enabled: view.enabled, office: view.office, ...change })
        .then((saved) => {
          queryClient.setQueryData(KEY, saved);
          // This person's own phone follows at once. Everybody else's does the next time they open the app.
          const { user, setUser } = useAuthStore.getState();
          if (user) setUser({ ...user, weather: saved.enabled && saved.server.ready });
          if ("office" in change) toast.success("The place is saved.");
        })
        .catch((error: unknown) => toast.error(sayError(error, "The weather setting could not be saved.")))
        .finally(() => {
          working.current = false;
          setBusy(false);
        })
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <CloudSun className="h-4 w-4 text-primary" aria-hidden="true" />
          Weather on the phone Home
        </CardTitle>
        <CardDescription>The weather on Home in the new phone design, with a line when rain is expected as the person's shift ends, or a storm or great heat.</CardDescription>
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
            {view.server.problem && <p role="status" className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm">{view.server.problem}</p>}
            <label className="flex min-h-[52px] cursor-pointer items-center gap-3">
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">Show the weather</span>
                <span className="block text-sm text-muted-foreground">
                  This server then sends the rounded position of the office or work site to the Norwegian weather institute (MET Norway), and for people who choose “Where I am” that of their
                  phone, rounded to about 11 km. No name goes with it, and the phone's position is not stored.
                </span>
              </span>
              <Switch checked={view.enabled} disabled={!view.server.ready && !view.enabled} aria-disabled={busy} onCheckedChange={(enabled) => save({ enabled })} aria-label="Show the weather on the phone Home" />
            </label>
            {view.enabled && !phoneDesign && <p className="text-sm text-muted-foreground">Nobody sees it yet: the new phone design is off.</p>}
            <Office key={JSON.stringify(view.office)} view={view} busy={busy} onSave={(office) => save({ office })} />
            <WeatherCredit />
          </>
        )}
      </CardContent>
    </Card>
  );
}
