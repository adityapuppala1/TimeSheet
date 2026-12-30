/** WHAT: who reacted to a message, or who has read it. */
import { useQuery } from "@tanstack/react-query";
import type { BuddyMessageView } from "@timesheet/shared";
import { hasRead, nameOf } from "../../lib/buddy/format";
import { useBuddy } from "../../lib/buddy/store";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";

export function MessagePeople({ chatId, message, what, onClose }: Readonly<{ chatId: number; message: BuddyMessageView; what: "reacted" | "read"; onClose: () => void }>) {
  const people = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const answer = useQuery({
    queryKey: ["buddy", what, chatId, message.seq, message.changeSeq],
    gcTime: 0,
    queryFn: async () => {
      if (what === "reacted") {
        const data = await buddyChatApi.reactions(chatId, message.seq);
        const names = Object.fromEntries(data.people.map((p) => [p.id, p]));
        return data.reactions.map((r) => ({ key: `${r.userId}${r.emoji}`, name: nameOf({ ...people, ...names }, r.userId, meId), extra: r.emoji }));
      }
      const data = await buddyChatApi.reads(chatId);
      return data.reads.filter((r) => r.userId !== meId && hasRead(r, message.seq)).map((r) => ({ key: r.userId, name: nameOf(people, r.userId, meId), extra: "" }));
    }
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-buddy-layer>
        <DialogHeader>
          <DialogTitle>{what === "reacted" ? "Reactions" : "Read by"}</DialogTitle>
          <DialogDescription className="sr-only">{what === "reacted" ? "Who reacted to this message" : "Who has read this message"}</DialogDescription>
        </DialogHeader>
        {answer.isPending && <p role="status">Loading…</p>}
        {answer.isError && <p role="alert">This could not be loaded.</p>}
        {answer.data?.length === 0 && <p>Nobody yet.</p>}
        <ul className="grid gap-2">
          {answer.data?.map((row) => (
            <li key={row.key} className="flex items-center justify-between gap-3">
              <span className="min-w-0 wrap-anywhere">{row.name}</span>
              <span className="text-xl">{row.extra}</span>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
