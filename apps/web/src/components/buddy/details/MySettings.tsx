/** WHAT: your own settings for a chat: muted, for how long, and favourite. */
import { BellOff, Star } from "lucide-react";
import type { ReactNode } from "react";
import type { BuddyChatView, BuddyMute } from "@timesheet/shared";
import { setMine } from "../../../lib/buddy/engine";
import { Switch } from "../../ui/switch";
import { SELECT, useWork } from "./use-work";

const LENGTHS: { value: Exclude<BuddyMute, "OFF">; label: string }[] = [
  { value: "ALWAYS", label: "Until I turn it off" },
  { value: "HOUR", label: "For an hour" },
  { value: "DAY", label: "For a day" },
  { value: "WEEK", label: "For a week" }
];
const until = (at: string) => new Date(at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** The whole row is the label, so it is an easy target for a finger. */
// While a change is saved it is not disabled, which would drop the focus to the page. A second press does nothing.
function Row({ icon, label, checked, busy, onChange }: Readonly<{ icon: ReactNode; label: string; checked: boolean; busy: boolean; onChange: (on: boolean) => void }>) {
  return (
    <label className="flex min-h-[44px] cursor-pointer items-center gap-2.5 text-sm font-semibold">
      {icon}
      <span className="min-w-0 flex-1">{label}</span>
      <Switch checked={checked} aria-disabled={busy} onCheckedChange={(on) => !busy && onChange(on)} aria-label={label} />
    </label>
  );
}

export function MySettings({ view }: Readonly<{ view: BuddyChatView }>) {
  const { busy, run } = useWork();
  const mute = (value: BuddyMute) => run(() => setMine(view.id, { mute: value }));
  const icon = "h-4 w-4 shrink-0 text-muted-foreground";
  return (
    <div className="border-y border-border py-1">
      <Row icon={<BellOff className={icon} aria-hidden="true" />} label="Mute" checked={view.muted} busy={busy} onChange={(on) => mute(on ? "ALWAYS" : "OFF")} />
      {view.muted && (
        <select aria-label="Mute for how long" className={`${SELECT} mb-2 text-sm`} value={view.mutedUntil ? "UNTIL" : "ALWAYS"} aria-disabled={busy} onChange={(e) => !busy && mute(e.target.value as BuddyMute)}>
          {view.mutedUntil && <option value="UNTIL">Until {until(view.mutedUntil)}</option>}
          {LENGTHS.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </select>
      )}
      <Row icon={<Star className={icon} aria-hidden="true" />} label="Favourite" checked={view.favourite} busy={busy} onChange={(on) => run(() => setMine(view.id, { favourite: on }))} />
    </div>
  );
}
