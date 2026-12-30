/**
 * WHAT: the person's Private chat devices in the profile (screen priv-07), and asking before one is removed. Any signed-in session of the person can
 * remove one.
 *
 * NOT OPENED BY ITSELF. The list comes with the engine, and opening it loads the library on a browser that is a device. So the profile shows it when
 * somebody asks (`?private-devices` in the address asks too, for the links of the notices).
 */
import { AlertTriangle, Info, Laptop, RotateCcw, Smartphone, Tablet, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocation } from "react-router";
import { BUDDY_PRIVATE_LIMITS, type BuddyPrivateDeviceView } from "@timesheet/shared";
import { openPrivate, removeDevice, usePrivate } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { failureText, Notice, TrialLine } from "./CompareNumbers";
import { StartAgain } from "./StartAgain";

export function DeviceIcon({ name }: Readonly<{ name: string }>) {
  let Icon = Laptop;
  if (/iPad|Tablet/i.test(name)) Icon = Tablet;
  else if (/iPhone|Android|phone/i.test(name)) Icon = Smartphone;
  return <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />;
}

const DAY = 86_400_000;
const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
/** "today", "yesterday" or "2 Dec" (with the year when it is another one). */
export function dayWords(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const days = Math.round((midnight(now) - midnight(at)) / DAY);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  return at.toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) });
}
export function lastOpened(iso: string): string {
  const day = dayWords(iso);
  return day === "today" ? `Last opened today, ${new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}` : `Last opened ${day}`;
}
export const closedDays = (device: Pick<BuddyPrivateDeviceView, "lastSeenAt">) => Math.floor((Date.now() - new Date(device.lastSeenAt).getTime()) / DAY);

/** Asks before a device goes. */
export function RemoveDevice({ device, onClose }: Readonly<{ device: BuddyPrivateDeviceView | null; onClose: () => void }>) {
  return (
    <AlertDialog open={device !== null} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>{device && <Ask device={device} onClose={onClose} />}</AlertDialogContent>
    </AlertDialog>
  );
}

function Ask({ device, onClose }: Readonly<{ device: BuddyPrivateDeviceView; onClose: () => void }>) {
  const devices = usePrivate((s) => s.server?.devices) ?? [];
  const here = usePrivate((s) => s.server?.hereId);
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const active = devices.filter((one) => one.state === "ACTIVE");
  const only = device.state === "ACTIVE" && active.length === 1;

  let what = device.id === here ? "The private messages kept on this device are deleted." : "It gets no new messages.";
  if (only) what = "This is your only device. The private messages on it are lost, and the people you write to are told.";
  else if (device.main) what = "This is your main device. Your other devices keep working, but you can't add a new one until you start again.";
  else if (device.state === "WAITING") what = "It asked to join and has not been let in. It gets no messages.";

  const remove = async () => {
    setBusy(true);
    setWrong(null);
    try {
      await removeDevice(device.id);
      onClose();
    } catch (error) {
      setWrong(failureText(error, "The device could not be removed. Reload the page and try again."));
      setBusy(false);
    }
  };
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>Remove {device.name}?</AlertDialogTitle>
        <AlertDialogDescription className="text-foreground">{what}</AlertDialogDescription>
      </AlertDialogHeader>
      <p className="text-sm text-muted-foreground">Messages already read or copied can't be taken back.</p>
      {wrong && <p role="alert" className="text-sm text-destructive">{wrong}</p>}
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <Button variant="outline" className="text-destructive hover:text-destructive" disabled={busy} onClick={() => runInBackground(remove())}>
          <Trash2 aria-hidden="true" /> Remove device
        </Button>
      </AlertDialogFooter>
    </>
  );
}

function Row({ device, here, onRemove }: Readonly<{ device: BuddyPrivateDeviceView; here: boolean; onRemove: () => void }>) {
  const days = closedDays(device);
  return (
    <li className="flex flex-col gap-3 py-3 first:pt-0 last:pb-0 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <DeviceIcon name={device.name} />
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            <span className="wrap-anywhere">{device.name}</span>
            {device.main && <Badge variant="secondary">Main</Badge>}
            {here && <Badge variant="outline">This device</Badge>}
          </p>
          {device.state === "WAITING" && <p className="text-xs text-muted-foreground">Waiting to join</p>}
          {device.state === "ACTIVE" && days < BUDDY_PRIVATE_LIMITS.closedWarnDays && <p className="text-xs text-muted-foreground">{lastOpened(device.lastSeenAt)}</p>}
          {device.state === "ACTIVE" && days >= BUDDY_PRIVATE_LIMITS.closedWarnDays && (
            <p className="flex items-start gap-1.5 text-xs font-semibold text-warning-ink">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Not opened for {days} days. It is removed after {BUDDY_PRIVATE_LIMITS.closedDays}.
            </p>
          )}
        </div>
      </div>
      <Button variant="outline" className="shrink-0 text-destructive hover:text-destructive" aria-label={`Remove ${device.name}`} onClick={onRemove}>
        <Trash2 aria-hidden="true" /> Remove
      </Button>
    </li>
  );
}

function List() {
  const phase = usePrivate((s) => s.phase);
  const server = usePrivate((s) => s.server);
  const [removing, setRemoving] = useState<BuddyPrivateDeviceView | null>(null);
  const [again, setAgain] = useState(false);
  useEffect(() => {
    runInBackground(openPrivate());
  }, []);

  if (!server) {
    let words = "Loading your devices…";
    if (phase === "OFF") words = "Private chat is not available for your account.";
    else if (phase === "NOT_SECURE") words = "This needs a secure (https) address. Normal chats work as before.";
    else if (phase === "NOT_SUPPORTED") words = "This browser can't open Private chat. Use a newer one.";
    else if (phase === "FAILED" || phase === "DAMAGED") words = "Your devices could not be loaded.";
    return (
      <div className="grid justify-items-start gap-2 text-sm">
        <p role="status">{words}</p>
        {(phase === "FAILED" || phase === "DAMAGED") && <Button variant="outline" onClick={() => runInBackground(openPrivate())}>Try again</Button>}
      </div>
    );
  }
  const used = server.devices.filter((one) => one.state === "ACTIVE").length;
  const max = BUDDY_PRIVATE_LIMITS.devicesMax;
  return (
    <div className="grid gap-4">
      <p className="text-sm text-muted-foreground" role="status">
        {used} of {max} devices.{used >= max && " Remove one to add another."}
      </p>
      {server.devices.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border px-4 py-3">
          {server.devices.map((device) => (
            <Row key={device.id} device={device} here={device.id === server.hereId} onRemove={() => setRemoving(device)} />
          ))}
        </ul>
      )}
      <Notice tone="info" icon={Info}>
        Lost a device? Remove it. It gets no new messages. If somebody has it open and signed in, they can still read what is on it until then. If you think the server was
        tampered with too, use <strong>Start again</strong>.
      </Notice>
      {server.hasIdentity && server.mode !== "STOPPED" && (
        <Button variant="outline" className="justify-self-start text-destructive hover:text-destructive max-sm:justify-self-stretch" onClick={() => setAgain(true)}>
          <RotateCcw aria-hidden="true" /> Start again
        </Button>
      )}
      <RemoveDevice device={removing} onClose={() => setRemoving(null)} />
      <StartAgain open={again} onClose={() => setAgain(false)} />
    </div>
  );
}

/** The part of the profile. */
export function Devices() {
  const { search } = useLocation();
  const [shown, setShown] = useState(() => new URLSearchParams(search).has("private-devices"));
  return (
    <div className="grid gap-3" data-testid="private-devices">
      <TrialLine className="rounded-md border" />
      {shown ? <List /> : <Button variant="outline" className="justify-self-start max-sm:justify-self-stretch" onClick={() => setShown(true)}>Show my devices</Button>}
    </div>
  );
}
