/** WHAT: changing a group's name, description, who may write and who may add people, and adding people to it. */
import { useState } from "react";
import { BUDDY_CHAT_LIMITS, type BuddyAdders, type BuddyChatView, type BuddyPersonView, type BuddySenders } from "@timesheet/shared";
import { took } from "../../../lib/buddy/engine";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { PeoplePicker } from "../PeoplePicker";
import { AddersChoice, SendersChoice } from "./GroupRights";
import { useWork } from "./use-work";

export function EditGroup({ view, onClose }: Readonly<{ view: BuddyChatView; onClose: () => void }>) {
  const [name, setName] = useState(view.name);
  const [about, setAbout] = useState(view.description ?? "");
  const [senders, setSenders] = useState<BuddySenders>(view.whoCanSend);
  const [adders, setAdders] = useState<BuddyAdders>(view.whoCanAdd);
  // Only owners decide who adds people.
  const owner = view.can.changeRoles;
  const { busy, run } = useWork();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Edit group</DialogTitle>
          <DialogDescription>Everyone in the group sees these.</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(async () => {
              took(await buddyChatApi.change(view.id, { name: name.trim(), description: about.trim(), whoCanSend: senders, ...(owner ? { whoCanAdd: adders } : {}) }));
              onClose();
            });
          }}
        >
          <label className="grid gap-1 text-sm font-semibold">
            Group name
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={BUDDY_CHAT_LIMITS.groupNameMax} className="h-[44px]" />
          </label>
          <label className="grid gap-1 text-sm font-semibold">
            About
            <Input value={about} onChange={(e) => setAbout(e.target.value)} maxLength={BUDDY_CHAT_LIMITS.descriptionMax} className="h-[44px]" />
          </label>
          <SendersChoice value={senders} onChange={setSenders} />
          {owner && <AddersChoice value={adders} onChange={setAdders} />}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !name.trim()}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function AddPeople({ view, members, onClose, onAdded }: Readonly<{ view: BuddyChatView; members: string[]; onClose: () => void; onAdded: () => void }>) {
  const [chosen, setChosen] = useState<BuddyPersonView[]>([]);
  const [share, setShare] = useState(false);
  const { busy, run } = useWork();
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add people</DialogTitle>
          <DialogDescription>Choose who to add to {view.name}.</DialogDescription>
        </DialogHeader>
        <PeoplePicker chosen={chosen} onChange={setChosen} exclude={members} />
        <label className="flex min-h-[44px] items-center gap-3 text-sm">
          <Checkbox checked={share} onCheckedChange={(v) => setShare(v === true)} />
          Let them read the earlier messages that you can see
        </label>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            disabled={busy || chosen.length === 0}
            onClick={() =>
              run(async () => {
                took(await buddyChatApi.addMembers(view.id, { userIds: chosen.map((p) => p.id), shareHistory: share }));
                onAdded();
                onClose();
              })
            }
          >
            Add
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
