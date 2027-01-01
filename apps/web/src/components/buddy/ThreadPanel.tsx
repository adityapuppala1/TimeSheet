/** WHAT: the replies to one message, with their own message box. */
import { X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { BuddyMessageView } from "@timesheet/shared";
import { useRulesAsked } from "../../lib/buddy-shell";
import { closeThread, jumpDone, loadThread, openThread, pin, react, setSurface } from "../../lib/buddy/engine";
import { sayError } from "../../lib/buddy/errors";
import { continues } from "../../lib/buddy/format";
import { useBuddy } from "../../lib/buddy/store";
import { runInBackground } from "../../lib/run-in-background";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { RulesNotice } from "./ChatRules";
import { Composer } from "./Composer";
import { DeleteMessage } from "./DeleteMessage";
import { DropZone } from "./files/AttachTray";
import { ForwardDialog } from "./files/ForwardDialog";
import { PendingSends } from "./files/PendingSends";
import { useAiCan } from "./ai/use-ask";
import { MakeTicketSheet } from "./cards/MakeTicketSheet";
import { useMayMakeTickets } from "./cards/may-make-tickets";
import { MessagePeople } from "./MessagePeople";
import { ReportMessage } from "./ReportMessage";
import { MessageRow, type MessageActions } from "./MessageRow";
import { PanelWait } from "./PanelWait";
import { IconButton } from "./parts";
import { capsFor, PendingMessage, useStableCaps } from "./Timeline";
import { useNeededView } from "./use-chat-open";

/** Loads further pages until the reply is there, then brings it into view. */
function useJumpInThread(chatId: number, rootSeq: number, box: RefObject<HTMLDivElement | null>) {
  const jump = useBuddy((s) => (s.jump?.chatId === chatId && s.jump.threadSeq === rootSeq ? s.jump : null));
  const ready = useBuddy((s) => Boolean(s.thread?.chatId === chatId && s.thread.rootSeq === rootSeq && s.thread.root));
  const [found, setFound] = useState<number | null>(null);
  const going = useRef<object | null>(null);
  useEffect(() => {
    if (!jump || !ready || going.current === jump) return;
    going.current = jump;
    const thread = () => {
      const held = useBuddy.getState().thread;
      return held?.chatId === chatId && held.rootSeq === rootSeq ? held : null;
    };
    const has = () => thread()?.messages.some((m) => m.seq === jump.seq);
    const go = async () => {
      for (let turns = 0; turns < 50 && !has() && thread()?.more && !thread()?.error; turns++) await loadThread();
      // Closed, or another message, since.
      if (!box.current || useBuddy.getState().jump !== jump) return;
      jumpDone();
      requestAnimationFrame(() => {
        const el = box.current?.querySelector<HTMLElement>(`[data-seq="${jump.seq}"]`);
        if (!el) {
          if (!thread()?.error) toast.info("This message was not found.");
          return;
        }
        el.scrollIntoView({ block: "center" });
        el.focus({ preventScroll: true });
        setFound(jump.seq);
        setTimeout(setFound, 2000, null);
      });
    };
    runInBackground(go());
  }, [jump, ready, chatId, rootSeq, box]);
  return found;
}

export function ThreadPanel({ chatId, rootSeq, onClose }: Readonly<{ chatId: number; rootSeq: number; onClose: () => void }>) {
  const needed = useNeededView(chatId);
  const { view } = needed;
  const thread = useBuddy((s) => (s.thread?.chatId === chatId && s.thread.rootSeq === rootSeq ? s.thread : null));
  const people = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const rulesFirst = useRulesAsked() !== null;
  const outbox = useBuddy((s) => s.outbox);
  const pending = outbox.filter((o) => o.chatId === chatId && o.threadSeq === rootSeq);
  const [editing, setEditing] = useState<BuddyMessageView | null>(null);
  const [deleting, setDeleting] = useState<BuddyMessageView | null>(null);
  const [reacted, setReacted] = useState<BuddyMessageView | null>(null);
  const [reporting, setReporting] = useState<BuddyMessageView | null>(null);
  const [forwarding, setForwarding] = useState<BuddyMessageView | null>(null);
  const [ticketFrom, setTicketFrom] = useState<BuddyMessageView | null>(null);
  const tickets = useMayMakeTickets();
  const { translate } = useAiCan();
  const sendFiles = useBuddy((s) => Boolean(s.status?.can.sendFiles));
  const box = useRef<HTMLDivElement>(null);
  const highlighted = useJumpInThread(chatId, rootSeq, box);
  // On a phone the thread is all there is on screen: its chat counts as being read.
  const surface = useId();
  useEffect(() => {
    setSurface(surface, { chatIds: [chatId], userIds: [] });
    return () => setSurface(surface, null);
  }, [surface, chatId, meId]);

  useEffect(() => {
    runInBackground(openThread(chatId, rootSeq));
    return closeThread;
    // Losing or getting back the right to write starts the engine afresh, without the thread.
  }, [chatId, rootSeq, writable]);

  const [openRow, setOpenRow] = useState<number | null>(null);
  const stableCaps = useStableCaps();
  const latest: MessageActions = {
    react: (message, emoji, on) => runInBackground(react(chatId, message.seq, emoji, on).catch((error: unknown) => toast.error(sayError(error)))),
    reply: () => {},
    edit: setEditing,
    remove: setDeleting,
    report: setReporting,
    forward: setForwarding,
    makeTicket: setTicketFrom,
    pin: (message, on) => runInBackground(pin(chatId, message.seq, on).catch((error: unknown) => toast.error(sayError(error)))),
    whoReacted: setReacted,
    whoRead: () => {},
    jumpTo: () => {},
    tapped: (seq) => setOpenRow((now) => (now === seq ? null : seq))
  };
  // Stable, so that rows are drawn again only when they change.
  const actions = useRef(latest);
  useLayoutEffect(() => {
    Object.assign(actions.current, latest);
  });
  // With more to load, what is held beyond the loaded pages (your own newest) goes below "Show more replies".
  const all = thread?.root ? [thread.root, ...thread.messages] : [];
  const rows = thread?.more ? all.filter((m, i) => i === 0 || m.seq <= thread.heldTo) : all;
  const beyond = all.slice(rows.length);
  const row = (message: BuddyMessageView, continued: boolean, root = false) =>
    view && (
      <div key={message.seq} className={root ? "border-b border-border pb-2" : undefined}>
        <MessageRow
          message={message}
          people={people}
          meId={meId}
          continued={continued}
          direct={view.kind === "DIRECT"}
          can={stableCaps({ ...capsFor(view, message, meId, writable, tickets, translate), reply: false, whoRead: false })}
          actions={actions.current}
          readCount={null}
          highlighted={highlighted === message.seq}
          tabbable
          open={openRow === message.seq}
        />
      </div>
    );

  return (
    <DropZone chatId={chatId} threadSeq={rootSeq} on={Boolean(sendFiles && view && writable && !view.sendBlock && !editing)} className="h-full min-h-0 min-w-0">
    <aside aria-label="Thread" className="flex h-full min-h-0 flex-col bg-card">
      <header className="in-data-short:hidden flex min-h-[60px] items-center justify-between gap-2 border-b border-border px-3">
        <h2 className="font-bold" tabIndex={-1} data-panel-title>Thread</h2>
        <IconButton icon={X} label="Close the thread" onClick={onClose} />
      </header>
      <div ref={box} className="@container relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden bg-background px-3 py-2">
        <PanelWait {...needed} />
        {/* Taken out of the group, the thread is let go of and nothing more will come. */}
        {view?.left && !thread && <p role="status" className="p-4 text-center text-sm">You are no longer in this group.</p>}
        {view && !(view.left && !thread) && !thread?.root && !thread?.error && <p role="status" className="p-4 text-center text-sm">Loading…</p>}
        {view && thread?.error && (
          <p role="alert" className="p-4 text-center text-sm">
            {thread.error} <Button variant="outline" onClick={() => runInBackground(loadThread())}>Try again</Button>
          </p>
        )}
        {rows.map((message, index) => row(message, index > 1 && continues(rows[index - 1], message), index === 0))}
        {thread?.more && <Button variant="ghost" className="w-full" onClick={() => runInBackground(loadThread())}>Show more replies</Button>}
        {beyond.map((message, index) => row(message, index > 0 && continues(beyond[index - 1], message)))}
        <PendingSends chatId={chatId} threadSeq={rootSeq} />
        {pending.map((item) => (
          <PendingMessage key={item.clientId} item={item} />
        ))}
      </div>
      {view && writable && !view.sendBlock && rulesFirst && <RulesNotice />}
      {view && writable && !view.sendBlock && !rulesFirst && <Composer key={editing?.seq ?? "new"} chatId={chatId} threadSeq={rootSeq} placeholder="Reply in thread" editing={editing} onDone={() => setEditing(null)} />}
      <DeleteMessage chatId={chatId} message={deleting} onClose={() => setDeleting(null)} />
      <ReportMessage chatId={chatId} message={reporting} onClose={() => setReporting(null)} />
      <ForwardDialog chatId={chatId} message={forwarding} onClose={() => setForwarding(null)} />
      {ticketFrom && view && <MakeTicketSheet key={ticketFrom.seq} view={view} message={ticketFrom} onClose={() => setTicketFrom(null)} />}
      {reacted && <MessagePeople chatId={chatId} message={reacted} what="reacted" onClose={() => setReacted(null)} />}
    </aside>
    </DropZone>
  );
}
