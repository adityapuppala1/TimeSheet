/**
 * Choosing several colleagues (report reviewers, investigation approvers). The list is the workspace's own people picker
 * (`/users`), cut to what the server accepts: active people, no AI teammates, no system accounts.
 */
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { BuddyPerson } from "@timesheet/shared";
import { REVIEWERS_MAX } from "../../lib/buddy-settings";
import { runInBackground } from "../../lib/run-in-background";
import { userApi, type UserRow } from "../../services/api";
import { Button } from "../ui/button";
import { SearchableSelect } from "../ui/searchable-select";

const selectable = (u: UserRow & { isAgent?: boolean }) => u.status === "ACTIVE" && !u.isAgent && !u.email.endsWith("@system.local");

export function usePeopleChoices(known: readonly BuddyPerson[]) {
  const users = useQuery({ queryKey: ["users", "list"], queryFn: userApi.list, retry: false });
  const list = (users.data ?? []).filter(selectable);
  const nameOf = (id: string) => known.find((p) => p.id === id)?.name ?? users.data?.find((u) => u.id === id)?.name ?? "Unknown person";
  return { list, nameOf, failed: users.isError, retry: users.refetch };
}

export function BuddyPeopleField({ label, ids, people, choices, errorId, noteOf, onChange }: Readonly<{
  label: string;
  ids: readonly string[];
  people: readonly BuddyPerson[];
  choices: ReturnType<typeof usePeopleChoices>;
  errorId?: string;
  /** Said after a person's name. */
  noteOf?: (id: string) => string | undefined;
  onChange: (ids: string[]) => void;
}>) {
  // After a removal the focus goes to the person who took that place, else the one before, else "Add a person".
  const group = useRef<HTMLDivElement>(null);
  const removedAt = useRef<number | null>(null);
  useEffect(() => {
    const at = removedAt.current;
    if (at === null) return;
    removedAt.current = null;
    const left = group.current?.querySelectorAll<HTMLElement>("[data-remove]");
    const next = left?.length ? left[Math.min(at, left.length - 1)] : group.current?.querySelector<HTMLElement>('[role="combobox"]');
    next?.focus();
  }, [ids]);
  // Two people may share a name; the department tells them apart, in the list and for its search.
  const count = new Map<string, number>();
  for (const u of choices.list) count.set(u.name, (count.get(u.name) ?? 0) + 1);
  const options = choices.list.filter((u) => !ids.includes(u.id)).map((u) => ({ id: u.id, name: (count.get(u.name) ?? 0) > 1 ? `${u.name} (${u.email})` : u.name }));
  return (
    <div ref={group} role="group" aria-label={label} aria-describedby={errorId} className="grid min-w-0 gap-2">
      {ids.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-2">
          {ids.map((id) => {
            const gone = people.find((p) => p.id === id)?.active === false;
            return (
              <li key={id} className="flex min-w-0 max-w-full items-center rounded-full border border-border bg-muted/40 pl-3 text-sm">
                <span className="min-w-0 break-words py-1">
                  {choices.nameOf(id)}
                  {gone && <span className="text-warning-ink"> (no longer active)</span>}
                  {noteOf?.(id) && <span className="text-xs text-muted-foreground"> · {noteOf(id)}</span>}
                </span>
                <button type="button" className="focus-ring grid h-[44px] w-[44px] shrink-0 place-items-center rounded-full hover:bg-muted" aria-label={`Remove ${choices.nameOf(id)}`} data-remove onClick={() => { removedAt.current = ids.indexOf(id); onChange(ids.filter((x) => x !== id)); }}>
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <AddPerson label={label} errorId={errorId} options={options} full={ids.length >= REVIEWERS_MAX} choices={choices} onAdd={(id) => onChange([...ids, id])} />
    </div>
  );
}

function AddPerson({ label, errorId, options, full, choices, onAdd }: Readonly<{ label: string; errorId?: string; options: { id: string; name: string }[]; full: boolean; choices: ReturnType<typeof usePeopleChoices>; onAdd: (id: string) => void }>) {
  if (choices.failed) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        The list of people could not be loaded.
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(choices.retry())}>Try again</Button>
      </p>
    );
  }
  if (full) return <p className="text-xs text-muted-foreground">{`${REVIEWERS_MAX} people is the most. Remove one to add another.`}</p>;
  return <SearchableSelect options={options} value="" onChange={(id) => id && onAdd(id)} placeholder="Add a person" searchPlaceholder="Search by name" emptyText="No one by that name." aria-label={`Add a person: ${label.toLowerCase()}`} aria-describedby={errorId} className="min-h-[44px] sm:max-w-xs" />;
}
