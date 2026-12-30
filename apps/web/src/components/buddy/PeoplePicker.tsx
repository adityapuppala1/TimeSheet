/** WHAT: find colleagues by name and choose them. Used for a new chat and for adding people to a group. */
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { BuddyPersonView } from "@timesheet/shared";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Input } from "../ui/input";
import { PersonAvatar } from "./parts";
import { BUDDY_CONTACTS_KEY } from "./keys";

export function PeoplePicker({ chosen, onChange, exclude = [] }: Readonly<{ chosen: BuddyPersonView[]; onChange: (people: BuddyPersonView[]) => void; exclude?: string[] }>) {
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const wait = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(wait);
  }, [text]);
  const found = useQuery({ queryKey: ["buddy", "people", q], queryFn: () => buddyChatApi.people(q), enabled: q.length >= 2 });
  const contacts = useQuery({ queryKey: BUDDY_CONTACTS_KEY, queryFn: buddyChatApi.contacts });
  const searching = q.length >= 2;
  const rows: (BuddyPersonView & { department?: string | null })[] = (searching ? (found.data?.people ?? []) : (contacts.data?.buddies ?? [])).filter(
    (p) => !exclude.includes(p.id) && !chosen.some((c) => c.id === p.id)
  );
  return (
    <div className="grid gap-2">
      {chosen.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Chosen people">
          {chosen.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onChange(chosen.filter((c) => c.id !== p.id))} aria-label={`Remove ${p.name}`} className="focus-ring inline-flex min-h-[44px] max-w-full items-center gap-1.5 rounded-full border border-primary bg-primary/10 px-3 text-sm font-semibold">
                <span className="truncate">{p.name}</span> <X className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Find a colleague by name" aria-label="Find a colleague by name" className="h-[44px]" />
      <p className="text-xs font-semibold text-muted-foreground">{searching ? "Colleagues" : "Your buddies"}</p>
      <ul className="grid gap-0.5">
        {rows.map((p) => (
          <li key={p.id}>
            <button type="button" onClick={() => onChange([...chosen, p])} className="focus-ring flex min-h-[48px] w-full items-center gap-3 rounded-lg px-2 text-left hover:bg-muted">
              <PersonAvatar name={p.name} url={p.avatarUrl} />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{p.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{[p.designation, p.department].filter(Boolean).join(", ")}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {found.isFetching && <p role="status" className="text-sm">Searching…</p>}
      {(found.isError || contacts.isError) && <p role="alert" className="text-sm text-destructive">People could not be loaded.</p>}
      {!found.isFetching && rows.length === 0 && (!searching || found.data?.people.length === 0) && (
        <p className="text-sm text-muted-foreground">{searching ? "Nobody found by that name." : "Type at least 2 letters to search."}</p>
      )}
    </div>
  );
}
