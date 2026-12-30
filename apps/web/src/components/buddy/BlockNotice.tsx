/** WHAT: why nothing can be written here, shown where the message box would be, with the one thing that can be done about it. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { BuddyChatView, BuddySendBlock } from "@timesheet/shared";
import { refreshView, took } from "../../lib/buddy/engine";
import { sayError } from "../../lib/buddy/errors";
import { runInBackground } from "../../lib/run-in-background";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { BUDDY_CONTACTS_KEY } from "./keys";

export const BLOCK_TEXT: Record<BuddySendBlock, string> = {
  READ_ONLY: "Buddy Chat can only be read at the moment.",
  LEFT: "You are no longer in this group. You can read what was written until then.",
  ARCHIVED: "This group is archived. Nobody can send messages.",
  ADMINS_ONLY: "Only owners and admins can send messages in this group.",
  YOU_BLOCKED: "You blocked this person. Unblock them to send a message.",
  REQUEST_NEEDED: "You can send a message once your buddy request is accepted.",
  PERSON_UNAVAILABLE: "This person can't be reached at the moment."
};

export function BlockNotice({ view }: Readonly<{ view: BuddyChatView }>) {
  const block = view.sendBlock!;
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const contacts = useQuery({ queryKey: BUDDY_CONTACTS_KEY, queryFn: buddyChatApi.contacts, enabled: block === "REQUEST_NEEDED" });
  const asked = contacts.data?.outgoing.some((o) => o.person.id === view.otherId);
  const theyAsked = contacts.data?.incoming.some((o) => o.person.id === view.otherId);

  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    runInBackground(
      work()
        .then(() => Promise.all([refreshView(view.id), queryClient.invalidateQueries({ queryKey: BUDDY_CONTACTS_KEY })]))
        .catch((error: unknown) => toast.error(sayError(error)))
        .finally(() => setBusy(false))
    );
  };
  const contact = (action: "UNBLOCK" | "INVITE" | "ACCEPT") => act(() => buddyChatApi.contact(view.otherId!, { action }));

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 border-t border-border bg-muted/50 p-3 text-center text-sm" role="status" data-block={block}>
      <span>{block === "REQUEST_NEEDED" && asked ? "Your buddy request is sent. You can write once it is accepted." : BLOCK_TEXT[block]}</span>
      {block === "YOU_BLOCKED" && view.otherId && <Button variant="outline" disabled={busy} onClick={() => contact("UNBLOCK")}>Unblock</Button>}
      {block === "REQUEST_NEEDED" && view.otherId && !asked && contacts.data && (
        <Button disabled={busy} onClick={() => contact(theyAsked ? "ACCEPT" : "INVITE")}>{theyAsked ? "Accept their request" : "Send a buddy request"}</Button>
      )}
      {block === "ARCHIVED" && view.can.archive && <Button variant="outline" disabled={busy} onClick={() => act(async () => took(await buddyChatApi.change(view.id, { archived: false })))}>Reopen group</Button>}
    </div>
  );
}
