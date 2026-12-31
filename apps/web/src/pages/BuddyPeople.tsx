/** WHAT: your buddies: requests to answer, the people you chat with, finding a colleague, and who you blocked. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import type { BuddyContactInput, BuddyPersonView } from "@timesheet/shared";
import { ReadOnlyLine } from "../components/buddy/StatusLines";
import { BUDDY_CONTACTS_KEY } from "../components/buddy/keys";
import { PersonAvatar } from "../components/buddy/parts";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { toast } from "../components/ui/toaster";
import { took } from "../lib/buddy/engine";
import { sayError } from "../lib/buddy/errors";
import { useBuddy } from "../lib/buddy/store";
import { useBuddyShell } from "../lib/buddy-shell";
import { runInBackground } from "../lib/run-in-background";
import { usePhoneFrame } from "../lib/phone-look";
import { cn } from "../lib/utils";
import "../components/phone/chat/chat.css";
import { buddyChatApi } from "../services/buddy-chat-api";

function Section({ title, empty, children }: Readonly<{ title: string; empty?: string; children: ReactNode[] }>) {
  return (
    <section aria-label={title} className="rounded-xl border border-border bg-card p-3">
      <h2 className="mb-1 font-bold">{title}</h2>
      {children.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : <ul className="divide-y divide-border">{children}</ul>}
    </section>
  );
}

function Row({ person, note, children }: Readonly<{ person: BuddyPersonView; note?: string | null; children?: ReactNode }>) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <PersonAvatar name={person.name} url={person.avatarUrl} />
      <span className="min-w-0 flex-1 basis-40">
        <span className="block truncate font-semibold">{person.name}</span>
        <span className="block wrap-anywhere text-xs text-muted-foreground">{note || person.designation}</span>
      </span>
      {children && <span className="ml-auto flex flex-wrap gap-2">{children}</span>}
    </li>
  );
}

export function BuddyPeoplePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const frame = usePhoneFrame();
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [q, setQ] = useState("");
  const contacts = useQuery({ queryKey: BUDDY_CONTACTS_KEY, queryFn: buddyChatApi.contacts });
  const found = useQuery({ queryKey: ["buddy", "people", q], queryFn: () => buddyChatApi.people(q), enabled: writable && q.length >= 2 });

  useEffect(() => {
    const wait = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(wait);
  }, [text]);
  // Looking at the requests is seeing them.
  useEffect(() => {
    if (contacts.data) useBuddyShell.setState({ requests: contacts.data.incoming.length });
  }, [contacts.data]);

  const work = (run: () => Promise<unknown>) => {
    setBusy(true);
    runInBackground(
      run()
        .catch((error: unknown) => toast.error(sayError(error)))
        .finally(() => setBusy(false))
    );
  };
  const act = (userId: string, action: BuddyContactInput["action"]) =>
    work(async () => {
      queryClient.setQueryData(BUDDY_CONTACTS_KEY, await buddyChatApi.contact(userId, { action }));
      await queryClient.invalidateQueries({ queryKey: ["buddy", "people"] });
    });
  const message = (userId: string) =>
    work(async () => {
      const view = await buddyChatApi.direct(userId);
      took(view);
      await navigate(`/app/chat/${view.id}`);
    });
  const button = (label: string, onClick: () => void, variant: "default" | "outline" | "ghost" = "outline") => (
    <Button variant={variant} disabled={busy} onClick={onClick}>{label}</Button>
  );
  const data = contacts.data;

  return (
    <div className={cn("mx-auto grid w-full max-w-3xl gap-4 p-3 pb-32 sm:p-6 lg:pb-6", frame && "pchat-people")}>
      <div className="flex items-center gap-2">
        <Link to="/app/chat" aria-label="Back to chats" className="focus-ring grid h-[44px] w-[44px] shrink-0 place-items-center rounded-lg hover:bg-muted">
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </Link>
        <h1 className="text-xl font-bold tracking-tight">Buddies</h1>
      </div>
      <ReadOnlyLine />
      {contacts.isPending && <p role="status">Loading…</p>}
      {contacts.isError && (
        <div className="grid justify-items-start gap-2" role="alert">
          <p>Your buddies could not be loaded.</p>
          {button("Try again", () => runInBackground(contacts.refetch()))}
        </div>
      )}
      {writable && (
        <section aria-label="Find a colleague" className="grid gap-2 rounded-xl border border-border bg-card p-3">
          <h2 className="font-bold">Find a colleague</h2>
          <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type at least 2 letters of a name" aria-label="Find a colleague" className="h-[44px]" />
          {found.isFetching && <p role="status" className="text-sm">Searching…</p>}
          {q.length >= 2 && found.data?.people.length === 0 && <p className="text-sm text-muted-foreground">Nobody found by that name.</p>}
          <ul className="divide-y divide-border">
            {q.length >= 2 &&
              found.data?.people.map((p) => (
                <Row key={p.id} person={p} note={[p.designation, p.department].filter(Boolean).join(", ")}>
                  {p.relation === "NONE" && button("Send request", () => act(p.id, "INVITE"))}
                  {p.relation === "INVITED" && <span className="self-center text-sm text-muted-foreground">Request sent</span>}
                  {p.relation === "INCOMING" && button("Accept", () => act(p.id, "ACCEPT"), "default")}
                  {p.relation === "BLOCKED" && button("Unblock", () => act(p.id, "UNBLOCK"))}
                  {p.relation !== "BLOCKED" && button("Message", () => message(p.id), "ghost")}
                </Row>
              ))}
          </ul>
        </section>
      )}
      {data && (
        <>
          {data.incoming.length > 0 && (
            <Section title="Requests to you">
              {data.incoming.map((r) => (
                <Row key={r.person.id} person={r.person} note={r.note}>
                  {writable && button("Accept", () => act(r.person.id, "ACCEPT"), "default")}
                  {writable && button("Decline", () => act(r.person.id, "DECLINE"))}
                </Row>
              ))}
            </Section>
          )}
          <Section title="My buddies" empty="No buddies yet.">
            {data.buddies.map((p) => (
              <Row key={p.id} person={p}>
                {writable && button("Message", () => message(p.id))}
                {writable && button("Remove", () => act(p.id, "REMOVE"), "ghost")}
                {writable && button("Block", () => act(p.id, "BLOCK"), "ghost")}
              </Row>
            ))}
          </Section>
          {data.outgoing.length > 0 && (
            <Section title="Requests you sent">
              {data.outgoing.map((r) => (
                <Row key={r.person.id} person={r.person}>
                  {writable && button("Withdraw", () => act(r.person.id, "REMOVE"), "ghost")}
                </Row>
              ))}
            </Section>
          )}
          {data.blocked.length > 0 && (
            <Section title="Blocked">
              {data.blocked.map((p) => (
                <Row key={p.id} person={p}>
                  {writable && button("Unblock", () => act(p.id, "UNBLOCK"))}
                </Row>
              ))}
            </Section>
          )}
        </>
      )}
    </div>
  );
}
