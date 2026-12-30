/** WHAT: your own messages that wait for their files to be checked, refused ones with the reason. Nobody else knows of them. */
import { CircleAlert, Clock, Send, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import { BUDDY_FILE_PROBLEM_WORDS, type BuddyFileProblem, type BuddyPending, type BuddyUpload } from "@timesheet/shared";
import { dropPending, sendRest } from "../../../lib/buddy/engine";
import { fileProblemOf, sayError } from "../../../lib/buddy/errors";
import { refusedNames, sizeText } from "../../../lib/buddy/files";
import { useBuddy } from "../../../lib/buddy/store";
import { runInBackground } from "../../../lib/run-in-background";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { MessageText } from "../MessageRow";
import { Dots } from "../parts";

/** `why`: "Send the rest" was refused because of this one. */
function FileLine({ file, why }: Readonly<{ file: BuddyUpload; why?: BuddyFileProblem }>) {
  const bad = file.state === "REFUSED" || Boolean(why);
  let Icon = file.state === "CLEAN" ? ShieldCheck : Clock;
  let words = file.state === "CLEAN" ? "Checked" : "Waiting to be checked";
  if (bad) {
    Icon = CircleAlert;
    words = BUDDY_FILE_PROBLEM_WORDS[why ?? file.problem ?? "NOT_CHECKED"];
  }
  return (
    <li className="flex min-w-0 items-start gap-2 text-sm">
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", bad ? "text-destructive-ink" : "text-muted-foreground")} aria-hidden="true" />
      <span className="min-w-0">
        <span className="block wrap-anywhere font-semibold">{file.name}</span>
        <span className={cn("block text-xs", bad ? "font-medium text-destructive-ink" : "text-muted-foreground")}>{sizeText(file.bytes)} · {words}</span>
      </span>
    </li>
  );
}

function headline(pending: BuddyPending): string {
  if (pending.state === "REFUSED") return "Not sent. A file was refused.";
  if (pending.state === "FAILED") return `Not sent. ${pending.reason ?? ""}`.trim();
  if (pending.files.some((f) => f.scannerAway)) return "The check takes longer than usual. It is sent as soon as it is done.";
  return "Checking files. Only you can see this until it is sent.";
}

export function PendingSend({ pending }: Readonly<{ pending: BuddyPending }>) {
  const writable = useBuddy((s) => Boolean(s.status?.available));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [refused, setRefused] = useState<{ why: BuddyFileProblem; ids: string[] } | null>(null);
  const waiting = pending.state === "WAITING";
  const rest = !waiting && (pending.files.some((f) => f.state !== "REFUSED") || Boolean(pending.html));
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setProblem("");
    setRefused(null);
    const failed = (error: unknown) => {
      setProblem(sayError(error));
      const why = fileProblemOf(error);
      // Those refused already are left out by the server.
      const sent = pending.files.filter((f) => f.state !== "REFUSED");
      if (why) setRefused({ why, ids: refusedNames(why, sent.map((f) => f.name)).map((at) => sent[at].id) });
    };
    runInBackground(work().catch(failed).finally(() => setBusy(false)));
  };
  return (
    <div className="mt-2 flex flex-col items-end" data-waiting={pending.state}>
      <div className="grid w-fit max-w-[min(620px,86%)] min-w-0 gap-2 wrap-anywhere rounded-2xl rounded-tr-sm border border-dashed border-primary/50 bg-primary/10 px-3 py-2">
        <ul className="grid gap-1.5">{pending.files.map((file) => <FileLine key={file.id} file={file} why={refused?.ids.includes(file.id) ? refused.why : undefined} />)}</ul>
        {pending.html && <MessageText html={pending.html} />}
      </div>
      <p className={cn("mt-1 flex max-w-[min(620px,86%)] items-center justify-end gap-1.5 text-right text-xs", waiting ? "text-muted-foreground" : "font-medium text-destructive-ink")} role="status">
        {waiting && <Dots />}
        <span>{headline(pending)}</span>
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        {rest && writable && (
          <Button variant="outline" disabled={busy} onClick={() => act(() => sendRest(pending.chatId, pending.id))}>
            <Send aria-hidden="true" /> {pending.state === "REFUSED" ? "Send the rest" : "Try again"}
          </Button>
        )}
        {writable && (
          <Button variant="ghost" disabled={busy} onClick={() => act(() => dropPending(pending.chatId, pending.id))}>
            <Trash2 aria-hidden="true" /> Delete
          </Button>
        )}
      </div>
      {problem && <p className="text-sm text-destructive-ink" role="alert">{problem}</p>}
    </div>
  );
}

/** Those of the chat itself (`threadSeq` 0) or of one thread. */
export function PendingSends({ chatId, threadSeq = 0 }: Readonly<{ chatId: number; threadSeq?: number }>) {
  const list = useBuddy((s) => s.pending[chatId]);
  return list?.filter((p) => (p.threadSeq ?? 0) === threadSeq).map((p) => <PendingSend key={p.id} pending={p} />);
}
