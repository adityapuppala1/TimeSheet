/** WHAT: who is in a group, and a small menu for each: make admin, make owner, remove. */
import { useQueryClient } from "@tanstack/react-query";
import { Crown, MoreHorizontal, Search, ShieldCheck, UserMinus, UserRound } from "lucide-react";
import { useRef, useState } from "react";
import type { BuddyChatView, BuddyMemberView } from "@timesheet/shared";
import { took } from "../../../lib/buddy/engine";
import { useBuddy } from "../../../lib/buddy/store";
import { runInBackground } from "../../../lib/run-in-background";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../ui/dropdown-menu";
import { Input } from "../../ui/input";
import { MENU_ITEM } from "../MessageToolbar";
import { IconButton, PersonAvatar, PresenceWords } from "../parts";
import { usePeopleShown } from "../use-chat-open";
import { membersKey, useMembers } from "./use-members";
import { useWork } from "./use-work";

type Role = BuddyMemberView["role"];
const ROLES: { role: Role; label: string; icon: typeof Crown }[] = [
  { role: "ADMIN", label: "Make admin", icon: ShieldCheck },
  { role: "OWNER", label: "Make owner", icon: Crown },
  { role: "MEMBER", label: "Make member", icon: UserRound }
];
const TAG: Partial<Record<Role, string>> = { OWNER: "Owner", ADMIN: "Admin" };

function MemberMenu({ member, roles, disabled, onRole, onRemove }: Readonly<{ member: BuddyMemberView; roles: boolean; disabled: boolean; onRole: (role: Role) => void; onRemove: () => void }>) {
  const [open, setOpen] = useState(false);
  // Not disabled while a change is saved: the focus comes back to it from the menu.
  return (
    <DropdownMenu open={open && !disabled} onOpenChange={(next) => setOpen(next && !disabled)}>
      <DropdownMenuTrigger asChild>
        <IconButton icon={MoreHorizontal} label={`More for ${member.person.name}`} aria-disabled={disabled || undefined} className="h-[36px] w-[36px] aria-disabled:opacity-50 pointer-coarse:h-[44px] pointer-coarse:w-[44px]" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[190px]">
        {roles &&
          ROLES.filter((r) => r.role !== member.role).map((r) => (
            <DropdownMenuItem key={r.role} className={MENU_ITEM} onSelect={() => onRole(r.role)}>
              <r.icon aria-hidden="true" /> {r.label}
            </DropdownMenuItem>
          ))}
        <DropdownMenuItem className={`${MENU_ITEM} text-destructive-ink`} onSelect={onRemove}>
          <UserMinus aria-hidden="true" /> Remove from group
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function MemberList({ view }: Readonly<{ view: BuddyChatView }>) {
  const meId = useBuddy((s) => s.meId);
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const queryClient = useQueryClient();
  const { text, setText, page, setPage, answer } = useMembers(view);
  usePeopleShown(answer.data?.members.map((m) => m.person.id) ?? [], true);
  const [removing, setRemoving] = useState<BuddyMemberView | null>(null);
  const { busy, run } = useWork();
  const change = (work: () => Promise<BuddyChatView>) =>
    run(async () => {
      took(await work());
      runInBackground(queryClient.invalidateQueries({ queryKey: membersKey(view.id) }));
    });
  const list = useRef<HTMLUListElement>(null);
  const confirmed = useRef(false);
  /** Their menu, or their row when they have none. */
  const toMember = (id: string | undefined) => {
    const row = id && list.current?.querySelector<HTMLElement>(`[data-member="${CSS.escape(id)}"]`);
    ((row && row.querySelector("button")) || row || list.current)?.focus();
  };
  /** To the next one when somebody is removed (at the end of the list the one before), back to the same one after Cancel. */
  const [after, setAfter] = useState<{ same: string; other: string | undefined } | null>(null);
  const askRemove = (member: BuddyMemberView) => {
    const all = answer.data?.members ?? [];
    const at = all.findIndex((m) => m.person.id === member.person.id);
    confirmed.current = false;
    setAfter({ same: member.person.id, other: (all[at + 1] ?? all[at - 1])?.person.id });
    setRemoving(member);
  };
  /** Owners may do everything; admins may only remove members. */
  const hasMenu = (m: BuddyMemberView) => writable && m.person.id !== meId && (view.can.changeRoles || (view.can.change && m.role === "MEMBER"));

  return (
    <section aria-label="Members" className="grid gap-1">
      <h3 className="font-bold">Members{view.memberCount === null ? "" : ` (${view.memberCount})`}</h3>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search members" aria-label="Search members" className="h-[40px] pl-9 pointer-coarse:h-[44px]" />
      </div>
      {answer.isError && <p role="alert" className="text-sm text-destructive-ink">Members could not be loaded.</p>}
      {answer.isPending && <p role="status" className="text-sm">Loading…</p>}
      {answer.data?.members.length === 0 && <p role="status" className="text-sm text-muted-foreground">Nobody has that name.</p>}
      <ul ref={list} tabIndex={-1} className="focus-ring rounded-lg">
        {answer.data?.members.map((m) => (
          <li key={m.person.id} data-member={m.person.id} tabIndex={-1} className="focus-ring rounded-lg flex min-h-[48px] items-center gap-2.5">
            <PersonAvatar name={m.person.name} url={m.person.avatarUrl} personId={m.person.id} className="h-[34px] w-[34px]" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold">{m.person.id === meId ? "You" : m.person.name}</span>
              {m.person.designation && <span className="block truncate text-xs text-muted-foreground">{m.person.designation}</span>}
              <PresenceWords id={m.person.id} className="block truncate text-xs text-muted-foreground" />
            </span>
            {TAG[m.role] && <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-foreground">{TAG[m.role]}</span>}
            {hasMenu(m) && (
              <MemberMenu member={m} roles={view.can.changeRoles} disabled={busy} onRole={(role) => change(() => buddyChatApi.role(view.id, m.person.id, role))} onRemove={() => askRemove(m)} />
            )}
          </li>
        ))}
      </ul>
      {(page > 1 || answer.data?.more) && (
        <div className="flex justify-between">
          <Button variant="ghost" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <Button variant="ghost" disabled={!answer.data?.more} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
      <AlertDialog open={Boolean(removing)} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            toMember(confirmed.current ? after?.other : after?.same);
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.person.name}?</AlertDialogTitle>
            <AlertDialogDescription>They can still read what was written while they were in the group.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction 
              onClick={() => {
                if (!removing) return;
                confirmed.current = true;
                change(() => buddyChatApi.removeMember(view.id, removing.person.id));
              }}
            >Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
