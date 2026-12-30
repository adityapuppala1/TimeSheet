/** WHAT: what can be done with the other person of a direct chat: buddy requests and blocking. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { BuddyChatView } from "@timesheet/shared";
import { took } from "../../../lib/buddy/engine";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { BUDDY_CONTACTS_KEY } from "../keys";
import { COMPACT, useWork } from "./use-work";

export function DirectActions({ view }: Readonly<{ view: BuddyChatView }>) {
  const queryClient = useQueryClient();
  const contacts = useQuery({ queryKey: BUDDY_CONTACTS_KEY, queryFn: buddyChatApi.contacts });
  const { busy, run } = useWork();
  const [blocking, setBlocking] = useState(false);
  const id = view.otherId;
  if (!id || !contacts.data) return null;
  const buddy = contacts.data.buddies.some((p) => p.id === id);
  const blocked = contacts.data.blocked.some((p) => p.id === id);
  const asked = contacts.data.outgoing.some((o) => o.person.id === id);
  const theyAsked = contacts.data.incoming.some((o) => o.person.id === id);
  const act = (action: "INVITE" | "ACCEPT" | "REMOVE" | "BLOCK" | "UNBLOCK") =>
    run(async () => {
      queryClient.setQueryData(BUDDY_CONTACTS_KEY, await buddyChatApi.contact(id, { action }));
      took(await buddyChatApi.chat(view.id));
    });
  return (
    <div className="flex flex-wrap justify-center gap-2">
      {!blocked && !buddy && !asked && <Button variant="outline" className={COMPACT} disabled={busy} onClick={() => act(theyAsked ? "ACCEPT" : "INVITE")}>{theyAsked ? "Accept buddy request" : "Send a buddy request"}</Button>}
      {asked && <p className="text-sm text-muted-foreground">Your buddy request is waiting for an answer.</p>}
      {buddy && <Button variant="outline" className={COMPACT} disabled={busy} onClick={() => act("REMOVE")}>Remove from buddies</Button>}
      {blocked ? (
        <Button variant="outline" className={COMPACT} disabled={busy} onClick={() => act("UNBLOCK")}>Unblock</Button>
      ) : (
        <Button variant="outline" className={`${COMPACT} text-destructive-ink`} disabled={busy} onClick={() => setBlocking(true)}>Block</Button>
      )}
      <AlertDialog open={blocking} onOpenChange={setBlocking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Block {view.name}?</AlertDialogTitle>
            <AlertDialogDescription>They can't write to you, and their messages in groups are folded away. They are not told.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => act("BLOCK")}>Block</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
