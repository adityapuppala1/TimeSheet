/**
 * WHAT: Profile, "App and notifications": install the app, notifications on this device, what they are about, and every device that gets them.
 * Also the target of the menu's "Install the app" and of Buddy Chat's notification choices (#devices).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PUSH_AREA_WORDS, pushAreas, type PushChoicesInput, type PushDeviceView, type PushOutsideHours, type PushView } from "@timesheet/shared";
import { Smartphone } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router";
import { endHere, pushSupport, switchOnHere, type PushSupport } from "../../lib/pwa/push";
import { serverAllowsWorker } from "../../lib/pwa/worker";
import { sayError } from "../../lib/buddy/errors";
import { approverSources } from "../../lib/my-approvals";
import { runInBackground } from "../../lib/run-in-background";
import { PUSH_KEY, pushApi } from "../../services/push-api";
import { useAuthStore } from "../../store/auth";
import { SELECT } from "../buddy/details/use-work";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toaster";
import { InstallHelp } from "./InstallHelp";
import { usePushWork } from "./use-push-work";

const NOT_POSSIBLE: Readonly<Record<Exclude<PushSupport, "READY">, string>> = {
  BLOCKED: "Your browser blocks notifications from this site. Allow them in the browser's site settings, then come back.",
  INSTALL_FIRST: "On an iPhone or iPad this works in the installed app. Add it to the home screen first, as described above.",
  STORE_APP: "The phone app can't show notifications yet. To get them on this phone, open this address in the phone's browser and install the app from there.",
  NONE: "This browser can't show notifications from a site."
};

const SIGN_IN_AGAIN = "You signed in without Remember me, so closing the browser ends your sign-in. Notifications would go on after that, for whoever uses this device next, so they can't be switched on here. If the device is yours, sign out and sign in again with Remember me ticked.";

function lasting(minutes: number): string {
  const [amount, unit] = minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${amount} ${unit}${amount === 1 ? "" : "s"}`;
}
/** Until when they arrive. A server may end a sign-in that is not used, and its notifications with it. */
const untilWhen = (idleMinutes: number): string =>
  idleMinutes > 0 ? `They arrive when the app is closed, but only for ${lasting(idleMinutes)} after you last used it: then your sign-in ends, and they stop until you sign in again.` : "They arrive when the app is closed, until you sign out or your sign-in runs out.";

function Part({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section className="grid min-w-0 gap-2 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

// While a change is saved it is not disabled, which would drop the focus to the page. A second press does nothing.
function Row({ label, hint, checked, busy, disabled, onChange }: Readonly<{ label: string; hint?: string; checked: boolean; busy: boolean; disabled?: boolean; onChange: (on: boolean) => void }>) {
  return (
    <label className="flex min-h-[52px] cursor-pointer items-center gap-3 py-1">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-sm text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} disabled={disabled} aria-disabled={busy} onCheckedChange={(on) => !busy && onChange(on)} aria-label={label} />
    </label>
  );
}

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

function DeviceRow({ device, busy, onTest, onRemove }: Readonly<{ device: PushDeviceView; busy: boolean; onTest?: () => void; onRemove: () => void }>) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <div className="min-w-0 flex-1 basis-44">
        <p className="break-words text-sm font-medium">
          {device.name}
          {device.here && <span className="font-normal text-muted-foreground"> (this device)</span>}
        </p>
        <p className="text-xs text-muted-foreground">
          Added {day(device.addedAt)}
          {device.lastSentAt ? `, last notified ${day(device.lastSentAt)}` : ""}
        </p>
      </div>
      <div className="flex gap-2">
        {onTest && (
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy} onClick={onTest} aria-label={`Send a test to ${device.name}`}>
            Send a test
          </Button>
        )}
        <Button type="button" variant="ghost" className="min-h-[44px]" disabled={busy} onClick={onRemove} aria-label={`Remove ${device.name}`}>
          Remove
        </Button>
      </div>
    </li>
  );
}

/** Why the switch has no effect now. */
function notNow(view: PushView): string | null {
  if (!view.decideAllowed) return "Your workspace does not allow this.";
  return view.choices.time ? null : `Switch on "${PUSH_AREA_WORDS.time.title}" above first.`;
}

/** What a phone on the table shows from then on is said before it is switched on. */
function Deciding({ view, busy, onChange }: Readonly<{ view: PushView; busy: boolean; onChange: (on: boolean) => void }>) {
  const { decide } = view.choices;
  const why = notNow(view);
  return (
    <Part title="Requests that wait for you">
      <Row
        label="Decide from notifications"
        hint={why ?? "The notification says who asks and for what, and has a button to approve it."}
        checked={decide}
        busy={busy}
        // On already, it can always be switched off.
        disabled={why !== null && !decide}
        onChange={onChange}
      />
      <p className="text-sm">Anyone who holds your phone can read it and press the button, even when the phone is locked.</p>
      <p className="text-sm text-muted-foreground">
        For leave, work from home, comp-off, overtime, attendance corrections and timesheets. A request with something to look at first, such as a colleague who is off on the same day, has no button. To reject one, open it. A button works once, for a day.
      </p>
    </Part>
  );
}

/** SERVICE_WORKER_ENABLED=false: the app removes its worker, so nothing can arrive, whatever the lists here hold. */
const OFF_ON_SERVER = "Notifications on devices are switched off on this server, so none are shown on your devices.";

function Notifications({ view, userId, serverOff }: Readonly<{ view: PushView; userId: string; serverOff: boolean }>) {
  const queryClient = useQueryClient();
  const { busy, run } = usePushWork();
  const support = pushSupport();
  const here = view.devices.find((d) => d.here);
  const may = approverSources(useAuthStore((s) => s.user));
  // `decideAllowed` is missing on a server from before this choice.
  const showDeciding = view.decideAllowed !== undefined && (may.team || may.timesheets || view.choices.decide);
  const refresh = () => queryClient.invalidateQueries({ queryKey: PUSH_KEY });

  const switchOver = (on: boolean) =>
    run(async () => {
      if (on) await switchOnHere(userId, view.publicKey!);
      else {
        await pushApi.remove(here!.id);
        await endHere();
      }
      await refresh();
    });
  const remove = (device: PushDeviceView) =>
    run(async () => {
      await pushApi.remove(device.id);
      if (device.here) await endHere();
      await refresh();
    });
  const test = (device: PushDeviceView) =>
    run(async () => {
      await pushApi.test(device.id);
      toast.success("Test sent", { description: device.here ? "It is not shown while you are looking at the app. Switch to another window to see one." : undefined });
      await refresh();
    });
  const choose = (change: PushChoicesInput) =>
    run(async () => {
      const choices = await pushApi.saveChoices(change);
      queryClient.setQueryData<PushView>(PUSH_KEY, (before) => before && { ...before, choices });
    });

  if (serverOff && !view.reason) {
    return (
      <>
        <Part title="Notifications on this device">
          <p className="text-sm text-muted-foreground">{OFF_ON_SERVER}</p>
        </Part>
        {view.devices.length > 0 && (
          <Part title="Your devices">
            <ul className="grid divide-y divide-border">
              {view.devices.map((device) => (
                <DeviceRow key={device.id} device={device} busy={busy} onRemove={() => remove(device)} />
              ))}
            </ul>
          </Part>
        )}
      </>
    );
  }
  if (view.reason) {
    return (
      <Part title="Notifications">
        <p className="text-sm text-muted-foreground">{view.reason === "OFF" ? "Notifications on devices are switched off in your workspace. An administrator can switch them on." : "Notifications on devices are not set up on this server."}</p>
      </Part>
    );
  }
  return (
    <>
      <Part title="Notifications on this device">
        {view.endsWithBrowser && <p className="text-sm text-muted-foreground">{SIGN_IN_AGAIN}</p>}
        {!view.endsWithBrowser && (support === "READY" || here) && (
          <Row label="Show notifications here" hint={untilWhen(view.idleMinutes)} checked={Boolean(here)} busy={busy} onChange={switchOver} />
        )}
        {!view.endsWithBrowser && support !== "READY" && !here && <p className="text-sm text-muted-foreground">{NOT_POSSIBLE[support]}</p>}
      </Part>
      {view.devices.length > 0 && (
        <>
          <Part title="What they are about">
            <div className="grid divide-y divide-border">
              {/* undefined: a server from before this choice. */}
              {pushAreas.filter((area) => view.choices[area] !== undefined).map((area) => (
                <Row key={area} label={PUSH_AREA_WORDS[area].title} hint={PUSH_AREA_WORDS[area].help} checked={view.choices[area]} busy={busy} onChange={(on) => choose({ [area]: on })} />
              ))}
              <Row label="Show who wrote in chat" hint="The name only, never the message. Others can read it on a locked screen." checked={view.choices.showNames} busy={busy} disabled={!view.choices.chat} onChange={(showNames) => choose({ showNames })} />
              <label className="grid min-w-0 gap-1 py-2 text-sm font-medium">
                Outside my working hours
                <select className={`${SELECT} font-normal`} value={view.choices.outsideHours} aria-disabled={busy} onChange={(e) => !busy && choose({ outsideHours: e.target.value as PushOutsideHours })}>
                  <option value="HOLD">No notifications</option>
                  <option value="SEND">Notifications as usual</option>
                </select>
              </label>
            </div>
          </Part>
          {showDeciding && <Deciding view={view} busy={busy} onChange={(decide) => choose({ decide })} />}
          <Part title="Your devices">
            <ul className="grid divide-y divide-border">
              {view.devices.map((device) => (
                <DeviceRow key={device.id} device={device} busy={busy} onTest={() => test(device)} onRemove={() => remove(device)} />
              ))}
            </ul>
          </Part>
        </>
      )}
    </>
  );
}

export function DevicesCard() {
  const userId = useAuthStore((s) => s.user?.id);
  const query = useQuery({ queryKey: PUSH_KEY, queryFn: pushApi.view, enabled: Boolean(userId), retry: false });
  const app = useQuery({ queryKey: ["app", "config"], queryFn: serverAllowsWorker, retry: false });
  const { hash } = useLocation();
  const top = useRef<HTMLDivElement>(null);
  const loaded = !query.isLoading && !app.isLoading;
  useEffect(() => {
    if (hash !== "#devices" || !loaded) return;
    top.current?.scrollIntoView?.({ block: "start" });
    top.current?.focus({ preventScroll: true });
  }, [hash, loaded]);
  return (
    <Card id="devices" ref={top} tabIndex={-1} className="scroll-mt-20 outline-none">
      <CardHeader>
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Smartphone className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <CardTitle>App and notifications</CardTitle>
            <CardDescription>On your phone or computer, without a store.</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-4">
        <Part title="Install the app">
          <InstallHelp />
        </Part>
        {query.data && userId && !app.isLoading && <Notifications view={query.data} userId={userId} serverOff={app.data === false} />}
        {(query.isLoading || app.isLoading) && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
        {query.isError && (
          <div role="alert" className="grid justify-items-start gap-2 text-sm">
            <p>{sayError(query.error, "Your devices could not be loaded.")}</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(query.refetch())}>Try again</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
