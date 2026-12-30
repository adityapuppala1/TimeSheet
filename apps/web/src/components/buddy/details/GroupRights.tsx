/** WHAT: the two choices every group has, for a new one and for one that is there: who can write, and who can add people. */
import type { BuddyAdders, BuddySenders } from "@timesheet/shared";
import { SELECT } from "./use-work";

export function SendersChoice({ value, onChange }: Readonly<{ value: BuddySenders; onChange: (value: BuddySenders) => void }>) {
  return (
    <label className="grid gap-1 text-sm font-semibold">
      Who can send messages
      <select className={`${SELECT} font-normal`} value={value} onChange={(e) => onChange(e.target.value as BuddySenders)}>
        <option value="EVERYONE">Everyone in the group</option>
        <option value="ADMINS">Owners and admins only</option>
      </select>
    </label>
  );
}

export function AddersChoice({ value, onChange }: Readonly<{ value: BuddyAdders; onChange: (value: BuddyAdders) => void }>) {
  return (
    <label className="grid gap-1 text-sm font-semibold">
      Who can add people
      <select className={`${SELECT} font-normal`} value={value} onChange={(e) => onChange(e.target.value as BuddyAdders)}>
        <option value="OWNERS">Owners only</option>
        <option value="ADMINS">Owners and admins</option>
        <option value="EVERYONE">Everyone in the group</option>
      </select>
    </label>
  );
}
