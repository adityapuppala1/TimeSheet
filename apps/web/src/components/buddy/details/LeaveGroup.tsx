/** WHAT: leaving a group. Its last owner first says who comes next, from all members and not only those listed first. */
import { LogOut } from "lucide-react";
import { useState } from "react";
import type { BuddyChatView, BuddyPersonView } from "@timesheet/shared";
import { took } from "../../../lib/buddy/engine";
import { useBuddy } from "../../../lib/buddy/store";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { useMembers } from "./use-members";
import { COMPACT, useWork } from "./use-work";

function NextOwner({ view, chosen, onChoose }: Readonly<{ view: BuddyChatView; chosen: BuddyPersonView | null; onChoose: (person: BuddyPersonView) => void }>) {
  const meId = useBuddy((s) => s.meId);
  const { text, setText, page, setPage, answer } = useMembers(view);
  const people = (answer.data?.members ?? []).map((m) => m.person).filter((p) => p.id !== meId && p.active);
  return (
    <fieldset className="grid min-w-0 gap-2 text-sm">
      <legend className="mb-1 font-semibold">You are its only owner. Who is the next owner?</legend>
      <Input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search all members" aria-label="Search all members" className="h-[44px]" />
      <div className="max-h-[220px] overflow-y-auto rounded-md border border-border p-1">
        {answer.isPending && <p role="status" className="p-2">Loading…</p>}
        {answer.isError && <p role="alert" className="p-2 text-destructive-ink">Members could not be loaded.</p>}
        {answer.data && !people.length && <p role="status" className="p-2 text-muted-foreground">Nobody else has that name.</p>}
        {people.map((p) => (
          <label key={p.id} className="flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-sm px-2 hover:bg-muted">
            <input type="radio" name="next-owner" className="focus-ring h-4 w-4 shrink-0 accent-primary" checked={chosen?.id === p.id} onChange={() => onChoose(p)} />
            <span className="min-w-0">
              <span className="block truncate font-semibold">{p.name}</span>
              {p.designation && <span className="block truncate text-xs text-muted-foreground">{p.designation}</span>}
            </span>
          </label>
        ))}
        {(page > 1 || answer.data?.more) && (
          <div className="flex justify-between">
            <Button type="button" variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <Button type="button" variant="ghost" disabled={!answer.data?.more} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        )}
      </div>
      <p role="status">{chosen ? `Next owner: ${chosen.name}` : "Nobody chosen yet."}</p>
    </fieldset>
  );
}

export function LeaveGroup({ view }: Readonly<{ view: BuddyChatView }>) {
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState<BuddyPersonView | null>(null);
  const { busy, run } = useWork();
  // The last one in a group just leaves; otherwise the last owner says who comes next.
  const needsNext = view.lastOwner && (view.memberCount ?? 0) > 1;
  return (
    <>
      <Button variant="ghost" className={`${COMPACT} justify-self-start text-destructive-ink`} onClick={() => { setNext(null); setOpen(true); }}>
        <LogOut aria-hidden="true" /> Leave group
      </Button>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>Leave {view.name}?</AlertDialogTitle>
            <AlertDialogDescription>You keep what was written until now, and get nothing new.</AlertDialogDescription>
          </AlertDialogHeader>
          {needsNext && <NextOwner view={view} chosen={next} onChoose={setNext} />}
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy || (needsNext && !next)} onClick={() => run(async () => took(await buddyChatApi.leave(view.id, needsNext ? next?.id : undefined)))}>
              Leave group
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
