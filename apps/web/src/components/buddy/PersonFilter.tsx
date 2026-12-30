/**
 * WHAT: "From" in the message search: one person, found by typing. In a group the server looks through all its members, in all chats
 * through the colleagues; people this tab knows already are there at once. In a direct chat there is only the other one.
 */
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronsUpDown } from "lucide-react";
import { useEffect, useId, useState } from "react";
import type { BuddyPersonView } from "@timesheet/shared";
import { learn } from "../../lib/buddy/engine";
import { nameOf } from "../../lib/buddy/format";
import { useBuddy } from "../../lib/buddy/store";
import { cn } from "../../lib/utils";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from "../ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";

/** The server looks for colleagues from this many letters on. */
const LEAST = 2;

/** The people to choose from, for what was typed. */
function useFound(chatId: number | null, open: boolean, text: string) {
  const [q, setQ] = useState("");
  useEffect(() => {
    const wait = setTimeout(() => setQ(text.trim()), text ? 250 : 0);
    return () => clearTimeout(wait);
  }, [text]);
  const view = useBuddy((s) => (chatId === null ? undefined : s.views[chatId]));
  const known = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const inGroup = view?.kind === "GROUP" && !view.left;
  const asks = open && (chatId === null ? q.length >= LEAST : inGroup);
  const answer = useQuery({
    queryKey: ["buddy", "search-people", chatId, q],
    queryFn: async () => {
      if (chatId === null) return { people: (await buddyChatApi.people(q)).people as BuddyPersonView[], more: false };
      const page = await buddyChatApi.members(chatId, q);
      return { people: page.members.map((m) => m.person), more: page.more };
    },
    enabled: asks,
    retry: false,
    staleTime: 60_000
  });
  let here = Object.values(known);
  if (view?.kind === "DIRECT") here = here.filter((p) => p.id === view.otherId);
  else if (chatId !== null) here = view?.people ?? [];
  const wanted = text.trim().toLocaleLowerCase();
  const all = new Map<string, BuddyPersonView>();
  for (const p of [...here.filter((h) => h.name.toLocaleLowerCase().includes(wanted)), ...(answer.data?.people ?? [])]) if (p.id !== meId) all.set(p.id, p);
  return {
    people: [...all.values()].sort((a, b) => a.name.localeCompare(b.name)),
    busy: answer.isFetching || (open && q !== text.trim()),
    failed: asks && answer.isError,
    /** There are more than those listed: typing finds them. */
    more: Boolean(answer.data?.more) || (chatId === null && wanted.length < LEAST)
  };
}

export function PersonFilter({ chatId, value, onChange }: Readonly<{ chatId: number | null; value: string; onChange: (personId: string) => void }>) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const known = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const { people, busy, failed, more } = useFound(chatId, open, text);
  const turn = (next: boolean) => {
    setOpen(next);
    setText("");
  };
  const choose = (person: BuddyPersonView | null, personId = person?.id ?? "") => {
    // So that its name can be shown.
    if (person) learn([person]);
    onChange(personId);
    turn(false);
  };
  let chosen = "Anyone";
  if (value) chosen = value === meId ? "Me" : nameOf(known, value);
  let said = "";
  if (failed) said = "People could not be loaded.";
  else if (busy) said = "Searching…";
  else if (!people.length && !more) said = "Nobody found by that name.";
  else if (more) said = "Type a name to find more people.";
  const row = (key: string, name: string, extra: string | null | undefined, pick: () => void) => (
    <CommandItem key={key || "anyone"} value={key || "anyone"} onSelect={pick} className="min-h-[44px]" data-person={key}>
      <Check className={cn("h-4 w-4 shrink-0", value === key ? "opacity-100" : "opacity-0")} aria-hidden="true" />
      <span className="min-w-0">
        <span className="block truncate">{name}</span>
        {extra && <span className="block truncate text-xs text-muted-foreground">{extra}</span>}
      </span>
    </CommandItem>
  );
  return (
    <div className="grid min-w-0 content-start gap-1">
      <span id={`${id}-label`} className="text-sm font-semibold">From</span>
      <Popover open={open} onOpenChange={turn}>
        <PopoverTrigger asChild>
          <Button id={id} type="button" variant="outline" role="combobox" aria-expanded={open} aria-labelledby={`${id}-label ${id}`} className="h-[44px] w-full min-w-0 justify-between px-3 font-normal">
            <span className="min-w-0 truncate">{chosen}</span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" aria-label="Whose messages" className="w-[min(288px,calc(100vw-1.5rem))] p-0">
          {/* The server does the looking. */}
          <Command shouldFilter={false} label="Find a person by name">
            <CommandInput value={text} onValueChange={setText} placeholder="Find a person by name" />
            <CommandList>
              <CommandGroup>
                {!text.trim() && row("", "Anyone", null, () => choose(null))}
                {!text.trim() && row(meId, "Me", null, () => choose(null, meId))}
                {people.map((p) => row(p.id, p.name, p.designation, () => choose(p)))}
              </CommandGroup>
            </CommandList>
            <p role="status" className={cn("px-3 text-xs text-muted-foreground", said && "border-t border-border py-2.5")}>{said}</p>
          </Command>
        </PopoverContent>
      </Popover>
    </div>
  );
}
