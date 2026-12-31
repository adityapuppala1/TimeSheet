/** The People list on a phone: search on the dark head, the other lists one tap away, people as plain rows. */
import { accountTypeLabels, type HrDirectoryEntry } from "@timesheet/shared";
import { Search, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { PersonAvatar } from "../../attendance/attendance-ui";
import { useVisibleNav } from "../../Sidebar";
import { HrSheet } from "../../people/ui";
import { Checkbox } from "../../ui/checkbox";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { PhoneHero, PhoneItem, PhoneList, Pill } from "../kit";
import "./people.css";

const LISTS = [
  { to: "/app/people/onboarding", label: "Joining" },
  { to: "/app/people/probation", label: "On trial" },
  { to: "/app/people/exits", label: "Leaving" },
  // Where people are added and invited: a super admin looks for that here.
  { to: "/app/users", label: "Users" }
];

export interface PhonePeopleProps {
  text: string;
  onText: (v: string) => void;
  includeInactive: boolean;
  onIncludeInactive: (v: boolean) => void;
  others: boolean;
  onOthers: (v: boolean) => void;
  items: HrDirectoryEntry[];
  stale: boolean;
  showProbation: boolean;
  statusText: (s: HrDirectoryEntry["status"]) => string;
}

function words(p: HrDirectoryEntry) {
  const job = [p.designation, p.department, p.employeeCode].filter(Boolean).join(", ");
  return (
    <>
      {job && <span className="block">{job}</span>}
      <span className="block">{p.workEmail}</span>
    </>
  );
}

function marks(p: HrDirectoryEntry, statusText: PhonePeopleProps["statusText"]) {
  if (p.status === "ACTIVE" && p.accountType === "EMPLOYEE") return null;
  return (
    <span className="ph-marks">
      {p.status !== "ACTIVE" && <Pill>{statusText(p.status)}</Pill>}
      {p.accountType !== "EMPLOYEE" && <Pill tone="info">{accountTypeLabels[p.accountType]}</Pill>}
    </span>
  );
}

export function PhonePeopleTop(props: Readonly<PhonePeopleProps>) {
  const [options, setOptions] = useState(false);
  // The same pages the sidebar offers this person, and no others.
  const mine = new Set(useVisibleNav().map((i) => i.to));
  const lists = LISTS.filter((l) => (l.to === "/app/people/probation" ? props.showProbation : mine.has(l.to)));
  const chosen = Number(props.includeInactive) + Number(props.others);
  return (
    <>
      <PhoneHero title="People" text="Everyone's HR record">
        <div className="ph-search">
          <Search aria-hidden="true" />
          <Input type="search" aria-label="Search people" placeholder="Name, email or employee code" autoComplete="off" value={props.text} onChange={(e) => props.onText(e.target.value)} />
        </div>
      </PhoneHero>
      <div className="ph-bar">
        <button type="button" className="focus-ring" onClick={() => setOptions(true)}>
          <SlidersHorizontal className="size-4" aria-hidden="true" />
          {chosen ? `Options (${chosen})` : "Options"}
        </button>
        {lists.map((l) => (
          <Link key={l.to} to={l.to} className="focus-ring">{l.label}</Link>
        ))}
      </div>
      <HrSheet open={options} onOpenChange={setOptions} title="Who is listed">
        <div className="grid gap-2">
          <div className="flex min-h-[44px] items-center gap-3">
            <Checkbox id="ph-inactive" checked={props.includeInactive} onCheckedChange={(v) => props.onIncludeInactive(v === true)} />
            <Label htmlFor="ph-inactive">Include deactivated people</Label>
          </div>
          <div className="flex min-h-[44px] items-center gap-3">
            <Checkbox id="ph-others" checked={props.others} onCheckedChange={(v) => props.onOthers(v === true)} />
            <Label htmlFor="ph-others">Show external and system accounts</Label>
          </div>
        </div>
      </HrSheet>
    </>
  );
}

export function PhonePeopleRows({ items, stale, statusText }: Readonly<PhonePeopleProps>) {
  return (
    <div className={stale ? "opacity-50" : undefined}>
      <PhoneList label="People">
        {items.map((p) => (
          <PhoneItem key={p.id} to={`/app/people/${encodeURIComponent(p.id)}`} mark={<PersonAvatar name={p.name} avatarUrl={p.avatarUrl} className="ph-face" />} title={p.name} text={<>{words(p)}{marks(p, statusText)}</>} />
        ))}
      </PhoneList>
    </div>
  );
}
