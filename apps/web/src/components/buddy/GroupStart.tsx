/** WHAT: people for a new group in one step: from a department, a project, or who joined lately. Everybody is chosen at first; take out whom you don't want. It is a list of now, not one the group follows. */
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { BuddyGroupPeople, BuddyGroupPeopleInput, BuddyGroupSources, BuddyPersonView } from "@timesheet/shared";
import { sayError } from "../../lib/buddy/errors";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SELECT } from "./details/use-work";
import { PersonAvatar } from "./parts";

export type StartFrom = BuddyGroupPeopleInput["from"];
const FROM: { from: StartFrom; button: string; label: string; first: string }[] = [
  { from: "DEPARTMENT", button: "A department", label: "Department", first: "Choose a department" },
  { from: "PROJECT", button: "A project", label: "Project", first: "Choose a project" },
  { from: "JOINED", button: "New colleagues", label: "Joined in the last", first: "Choose how many days" }
];

function optionsOf(sources: BuddyGroupSources | undefined, from: StartFrom): { value: string; words: string }[] {
  if (!sources) return [];
  if (from === "DEPARTMENT") return sources.departments.map((name) => ({ value: name, words: name }));
  if (from === "PROJECT") return sources.projects.map(({ id, name }) => ({ value: id, words: name }));
  return sources.joinedDays.map((days) => ({ value: String(days), words: `${days} days` }));
}
function askFor(from: StartFrom, value: string): BuddyGroupPeopleInput {
  if (from === "DEPARTMENT") return { from, department: value };
  if (from === "PROJECT") return { from, projectId: value };
  return { from, days: Number(value) as 30 | 60 | 90 };
}

export const useGroupSources = (on: boolean) => useQuery({ queryKey: ["buddy", "group-sources"], queryFn: buddyChatApi.groupSources, enabled: on, staleTime: 60_000 });

/** The ways to begin that have something to choose from. */
export function StartButtons({ sources, onStart }: Readonly<{ sources: BuddyGroupSources | undefined; onStart: (from: StartFrom) => void }>) {
  const ways = FROM.filter(({ from }) => optionsOf(sources, from).length > 0);
  if (ways.length === 0) return null;
  return (
    <div role="group" aria-label="Begin a group with everyone from" className="grid gap-1.5">
      <p aria-hidden="true" className="text-xs font-semibold text-muted-foreground">Or begin a group with everyone from</p>
      <div className="flex flex-wrap gap-2">
        {ways.map(({ from, button }) => (
          <Button key={from} type="button" variant="outline" className="h-[44px]" onClick={() => onStart(from)}>{button}</Button>
        ))}
      </div>
    </div>
  );
}

type Found = BuddyGroupPeople["people"][number];

function People({ found, out, onOut }: Readonly<{ found: BuddyGroupPeople; out: ReadonlySet<string>; onOut: (out: ReadonlySet<string>) => void }>) {
  const [filter, setFilter] = useState("");
  const { people, total } = found;
  const wanted = filter.trim().toLocaleLowerCase();
  const shown = wanted ? people.filter((p) => p.name.toLocaleLowerCase().includes(wanted)) : people;
  const take = (person: Found, on: boolean) => {
    const next = new Set(out);
    if (on) next.delete(person.id);
    else next.add(person.id);
    onOut(next);
  };
  if (people.length === 0) return <p role="status" className="text-sm text-muted-foreground">Nobody else here can use Buddy Chat.</p>;
  const chosen = people.length - out.size;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p role="status" className="text-sm font-semibold">{chosen} of {people.length} {people.length === 1 ? "person" : "people"} chosen</p>
        <Button type="button" variant="ghost" className="h-[44px]" onClick={() => onOut(chosen === 0 ? new Set() : new Set(people.map((p) => p.id)))}>{chosen === 0 ? "Choose all" : "Choose none"}</Button>
      </div>
      {total > people.length && <p role="alert" className="text-sm text-destructive-ink">There are {total} people. Only the first {people.length} are listed, because a group can't hold more.</p>}
      {people.length > 8 && <Input type="search" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find in this list" aria-label="Find in this list" className="h-[44px]" />}
      <ul aria-label="People" className="max-h-[45dvh] overflow-y-auto rounded-lg border border-border p-1">
        {shown.map((p) => (
          <li key={p.id} className="[contain-intrinsic-size:auto_52px] [content-visibility:auto]">
            <label className="flex min-h-[52px] cursor-pointer items-center gap-3 rounded-lg px-2 hover:bg-muted">
              <Checkbox checked={!out.has(p.id)} onCheckedChange={(on) => take(p, on === true)} aria-label={p.name} />
              <PersonAvatar name={p.name} url={p.avatarUrl} className="h-[34px] w-[34px]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{p.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{p.relation === "BLOCKED" ? "You blocked this person" : [p.designation, p.department].filter(Boolean).join(", ")}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p role="status" className="text-sm text-muted-foreground">Nobody in this list has that name.</p>}
    </div>
  );
}

/** `onChange`: who is chosen now, and a name for the group where there is an obvious one. */
export function GroupStart({ from, sources, onBack, onChange }: Readonly<{ from: StartFrom; sources: BuddyGroupSources; onBack: () => void; onChange: (chosen: BuddyPersonView[], name: string) => void }>) {
  const { label, first } = FROM.find((f) => f.from === from)!;
  const options = optionsOf(sources, from);
  const [value, setValue] = useState("");
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const id = useId();
  const found = useQuery({ queryKey: ["buddy", "group-people", from, value], queryFn: () => buddyChatApi.groupPeople(askFor(from, value)), enabled: value !== "", gcTime: 0 });
  // How somebody joined is nobody else's matter, so nothing is suggested that would say it.
  const name = from === "JOINED" ? "" : (options.find((o) => o.value === value)?.words ?? "");
  const { data } = found;
  useEffect(() => {
    // Whom you blocked is in the list, and not chosen.
    setOut(new Set(data?.people.filter((p) => p.relation === "BLOCKED").map((p) => p.id)));
  }, [data]);
  useEffect(() => {
    onChange((data?.people ?? []).filter((p) => !out.has(p.id)), name);
    // Told when the list or the choice changes; `onChange` is made anew on every draw.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, out, name]);
  return (
    <div className="grid gap-3">
      <Button type="button" variant="ghost" className="h-[44px] justify-self-start" onClick={onBack}>
        <ArrowLeft aria-hidden="true" /> Choose by name
      </Button>
      <div className="grid gap-1">
        <label htmlFor={id} className="text-sm font-semibold">{label}</label>
        {/* The focus goes where the button was pressed for. */}
        <select id={id} autoFocus className={SELECT} value={value} onChange={(e) => setValue(e.target.value)}>
          <option value="" disabled>{first}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.words}</option>)}
        </select>
      </div>
      {found.isFetching && <p role="status" className="text-sm">Loading…</p>}
      {found.isError && <p role="alert" className="text-sm text-destructive-ink">{sayError(found.error, "The people could not be loaded.")}</p>}
      {data && <People key={value} found={data} out={out} onOut={setOut} />}
      {data && data.people.length > 0 && <p className="text-xs text-muted-foreground">These are the people of today. Whoever comes later has to be added.</p>}
    </div>
  );
}
