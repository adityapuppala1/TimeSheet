/**
 * WHAT: one person of a request, found by name (GET /buddy/investigations/people): anybody of the workspace but yourself, people who have
 * left too. The server answers only whoever may ask.
 */
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { BUDDY_INVESTIGATION_LIMITS } from "@timesheet/shared";
import { sayError, statusOf } from "../../../lib/buddy/errors";
import { INVESTIGATIONS_KEY, UNKEPT } from "../../../lib/buddy/investigations";
import { cn } from "../../../lib/utils";
import { buddyInvestigationsApi as api } from "../../../services/buddy-investigations-api";
import { useAuthStore } from "../../../store/auth";
import { Button } from "../../ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "../../ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";

export interface Chosen {
  id: string;
  name: string;
  hasLeft: boolean;
}
export const chosenName = (person: Chosen) => (person.hasLeft ? `${person.name} (has left)` : person.name);
const MIN = BUDDY_INVESTIGATION_LIMITS.peopleMin;

function useFound(open: boolean, text: string) {
  const meId = useAuthStore((s) => s.user?.id);
  const [q, setQ] = useState("");
  useEffect(() => {
    const wait = setTimeout(() => setQ(text.trim()), 250);
    return () => clearTimeout(wait);
  }, [text]);
  const found = useQuery({ queryKey: [...INVESTIGATIONS_KEY, meId, "people", q], queryFn: () => api.people(q), ...UNKEPT, enabled: open && q.length >= MIN });
  const rows = q.length >= MIN ? (found.data?.people ?? []) : [];
  let said = found.isFetching ? "Searching…" : "";
  // A 404 says nothing a person can use here.
  if (found.isError) said = statusOf(found.error) === 404 ? "People could not be loaded." : sayError(found.error, "People could not be loaded.");
  else if (q.length < MIN) said = `Type at least ${MIN} letters.`;
  else if (found.data?.people.length === 0) said = "Nobody found by that name.";
  return { rows, said };
}

export function PersonSelect({ label, value, onChange, error }: Readonly<{ label: string; value: Chosen | null; onChange: (person: Chosen) => void; error?: string }>) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const { rows, said } = useFound(open, text);
  const turn = (next: boolean) => {
    setOpen(next);
    setText("");
  };
  return (
    <div className="grid min-w-0 content-start gap-1">
      <span id={`${id}-label`} className="text-sm font-semibold">{label}</span>
      <Popover open={open} onOpenChange={turn} modal>
        <PopoverTrigger asChild>
          <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} aria-labelledby={`${id}-label ${id}`} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} className={cn("h-[44px] w-full min-w-0 justify-between px-3 font-normal", error && "border-destructive")}>
            <span className="min-w-0 truncate">{value ? chosenName(value) : "Choose"}</span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" aria-label={label} className="w-[min(288px,calc(100vw-1.5rem))] p-0">
          <Command shouldFilter={false} label="Find a person by name">
            <CommandInput value={text} onValueChange={setText} placeholder="Find a person by name" />
            <CommandList>
              <CommandGroup>
                {rows.map((p) => (
                  <CommandItem key={p.id} value={p.id} data-person={p.id} className="min-h-[44px]" onSelect={() => {
                    onChange(p);
                    turn(false);
                  }}>
                    <Check className={cn("h-4 w-4 shrink-0", value?.id === p.id ? "opacity-100" : "opacity-0")} aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block truncate">{p.name}</span>
                      {p.hasLeft && <span className="block text-xs text-muted-foreground">Has left</span>}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
            <p role="status" className={cn("px-3 text-xs text-muted-foreground", said && "border-t border-border py-2.5")}>{said}</p>
          </Command>
        </PopoverContent>
      </Popover>
      {error && <p id={`${id}-error`} className="text-sm font-medium text-destructive-ink">{error}</p>}
    </div>
  );
}
