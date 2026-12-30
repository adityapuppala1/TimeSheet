/** WHAT: about one chat: your own settings for it, and for a group its name, members and leaving. The parts are in details/. */
import { useQueryClient } from "@tanstack/react-query";
import { Archive, Image as ImageIcon, Images, Pencil, ShieldAlert, UserPlus, X } from "lucide-react";
import { useState } from "react";
import { BUDDY_INVESTIGATIONS_NOTICE, type BuddyChatView } from "@timesheet/shared";
import { took } from "../../lib/buddy/engine";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";
import { DirectActions } from "./details/DirectActions";
import { AddPeople, EditGroup } from "./details/GroupDialogs";
import { GroupPicture } from "./details/GroupPicture";
import { LeaveGroup } from "./details/LeaveGroup";
import { MemberList } from "./details/MemberList";
import { MySettings } from "./details/MySettings";
import { membersKey } from "./details/use-members";
import { COMPACT, useWork } from "./details/use-work";
import { PanelWait } from "./PanelWait";
import { ChatAvatar, IconButton } from "./parts";
import { useNeededView } from "./use-chat-open";

/** The compact buttons under a group's name. */
function GroupButtons({ view }: Readonly<{ view: BuddyChatView }>) {
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<"edit" | "add" | "picture" | null>(null);
  const files = useBuddy((s) => Boolean(s.status?.can.sendFiles));
  const close = () => setDialog(null);
  return (
    <div className="mt-1 flex flex-wrap justify-center gap-2">
      {view.can.change && (
        <Button variant="outline" className={COMPACT} onClick={() => setDialog("edit")}>
          <Pencil aria-hidden="true" /> Edit
        </Button>
      )}
      {view.can.changeRoles && (files || view.pictureId) && (
        <Button variant="outline" className={COMPACT} onClick={() => setDialog("picture")}>
          <ImageIcon aria-hidden="true" /> Picture
        </Button>
      )}
      {view.can.addPeople && !view.left && (
        <Button variant="outline" className={COMPACT} onClick={() => setDialog("add")}>
          <UserPlus aria-hidden="true" /> Add people
        </Button>
      )}
      {dialog === "edit" && <EditGroup view={view} onClose={close} />}
      {dialog === "picture" && <GroupPicture view={view} onClose={close} />}
      {dialog === "add" && (
        <AddPeople view={view} members={view.memberIds} onClose={close} onAdded={() => runInBackground(queryClient.invalidateQueries({ queryKey: membersKey(view.id) }))} />
      )}
    </div>
  );
}

export function DetailsPanel({ chatId, onClose, onLibrary }: Readonly<{ chatId: number; onClose: () => void; onLibrary?: () => void }>) {
  const needed = useNeededView(chatId);
  const { view } = needed;
  const person = useBuddy((s) => s.people[s.views[chatId]?.otherId ?? ""]);
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const investigations = useBuddy((s) => Boolean(s.status?.investigations));
  const { busy, run } = useWork();
  const group = view?.kind === "GROUP";
  return (
    <aside aria-label="Details" className="flex h-full min-h-0 flex-col bg-card">
      <header className="flex min-h-[60px] items-center justify-between gap-2 border-b border-border px-3">
        <h2 className="font-bold" tabIndex={-1} data-panel-title>Details</h2>
        <IconButton icon={X} label="Close details" onClick={onClose} />
      </header>
      <PanelWait {...needed} />
      {view && (
        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-3">
          <div className="grid justify-items-center gap-1 text-center">
            <ChatAvatar chat={view} url={person?.avatarUrl} large className="h-16 w-16 text-lg" />
            <p className="max-w-full wrap-anywhere text-lg font-bold">{view.name}</p>
            {!group && person?.designation && <p className="text-sm text-muted-foreground">{person.designation}</p>}
            {view.description && <p className="max-w-full wrap-anywhere text-sm text-muted-foreground">{view.description}</p>}
            {group && writable && <GroupButtons view={view} />}
            {onLibrary && (
              <Button variant="outline" className={`${COMPACT} mt-1`} onClick={onLibrary}>
                <Images aria-hidden="true" /> Library
              </Button>
            )}
          </div>
          {investigations && (
            <div className="flex gap-2 rounded-lg bg-muted p-3 text-sm" data-who-can-read>
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div className="min-w-0">
                <p className="font-semibold">Who can read this</p>
                <p>{BUDDY_INVESTIGATIONS_NOTICE}</p>
              </div>
            </div>
          )}
          {writable && <MySettings view={view} />}
          {!group && writable && <DirectActions view={view} />}
          {group && !view.left && <MemberList view={view} />}
          {group && writable && (view.can.archive || view.can.leave) && (
            <div className="grid gap-1 border-t border-border pt-3">
              {view.can.archive && (
                <Button variant="ghost" className={`${COMPACT} justify-self-start`} disabled={busy} onClick={() => run(async () => took(await buddyChatApi.change(view.id, { archived: !view.archived })))}>
                  <Archive aria-hidden="true" /> {view.archived ? "Reopen group" : "Archive group"}
                </Button>
              )}
              {view.can.leave && <LeaveGroup view={view} />}
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
