/**
 * WHAT: where a private message is written: a plain text box and nothing else (plan, section 7). The attributes keep the browser from sending the text
 * to a spelling or translation service. Nothing is asked of any server while somebody types. What isn't sent is held in memory only.
 */
import { Lock, Paperclip, Reply, SendHorizontal, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { BUDDY_PRIVATE_ENVELOPE } from "@timesheet/shared";
import { PrivateRefusal, sendText, usePrivate, whyOf, type KeptMessage } from "../../../lib/buddy/private";
import { onSignOut } from "../../../lib/sign-out";
import { IconButton } from "../parts";

/** By chat. Emptied at sign-out, and whenever Private chat closes here. */
const drafts = new Map<number, string>();
onSignOut(() => drafts.clear());
usePrivate.subscribe(({ phase }) => {
  if (phase !== "OPEN" && phase !== "OPENING") drafts.clear();
});

export const NO_FILES = "Private chat can't send files. Use a normal chat.";

/** In place of the box: why nothing can be written here. */
export function ClosedBox({ children }: Readonly<{ children: string }>) {
  return (
    <div className="border-t border-border p-3">
      <p className="flex min-h-[46px] items-center gap-2 rounded-xl border border-dashed border-border bg-muted px-3 py-2 text-sm text-muted-foreground" data-closed-box>
        <Lock className="h-4 w-4 shrink-0" aria-hidden="true" /> {children}
      </p>
    </div>
  );
}

const hasFiles = (data: DataTransfer | null) => Boolean(data && [...data.types].includes("Files"));

export function TextBox({ chatId, userId, name, replyTo, replyName, onDone }: Readonly<{ chatId: number; userId: string; name: string; replyTo: KeptMessage | null; replyName: string; onDone: () => void }>) {
  const [text, setText] = useState(() => drafts.get(chatId) ?? "");
  const [wrong, setWrong] = useState("");
  const [noFiles, setNoFiles] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);

  // As high as what is in it, up to a few lines.
  useLayoutEffect(() => {
    const at = box.current;
    if (!at) return;
    at.style.height = "auto";
    at.style.height = `${Math.min(at.scrollHeight, 160)}px`;
  }, [text]);
  useLayoutEffect(() => {
    if (replyTo) box.current?.focus();
  }, [replyTo]);

  const write = (next: string) => {
    setText(next);
    setNoFiles(false);
    setWrong("");
    if (next) drafts.set(chatId, next);
    else drafts.delete(chatId);
  };
  const send = () => {
    const words = text.trim();
    if (!words) return;
    try {
      sendText({ chatId, userId }, words, replyTo?.id);
    } catch (error) {
      setWrong((error instanceof PrivateRefusal && error.say) || (whyOf(error) === "NOT_A_MESSAGE" ? "This message is too long." : "Messages can't be sent at the moment."));
      return;
    }
    write("");
    onDone();
    box.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" && replyTo) {
      event.preventDefault();
      onDone();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };
  /** A file is neither attached nor opened by the browser in place of the page. */
  const refuse = (event: ClipboardEvent | DragEvent, data: DataTransfer | null) => {
    if (!hasFiles(data)) return;
    event.preventDefault();
    setNoFiles(true);
  };

  return (
    <div className="border-t border-border p-3" onDragOver={(e) => hasFiles(e.dataTransfer) && e.preventDefault()} onDrop={(e) => refuse(e, e.dataTransfer)}>
      {noFiles && (
        <p role="status" className="mb-2 flex items-center gap-2 rounded-lg bg-info/10 px-3 py-2 text-sm">
          <Paperclip className="h-4 w-4 shrink-0 text-info" aria-hidden="true" /> {NO_FILES}
        </p>
      )}
      {wrong && <p role="alert" className="mb-2 text-sm text-destructive-ink">{wrong}</p>}
      {replyTo && (
        <div className="mb-2 flex items-center gap-2 rounded-lg border-l-2 border-primary bg-muted py-1 pl-2">
          <Reply className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-sm">
            <span className="block font-semibold">Replying to {replyName}</span>
            <span className="block truncate text-muted-foreground" translate="no">{replyTo.text}</span>
          </p>
          <IconButton icon={X} label="Stop replying" onClick={onDone} />
        </div>
      )}
      <div className="flex items-end gap-2 rounded-xl border border-input bg-background p-1 focus-within:ring-2 focus-within:ring-ring">
        <textarea
          ref={box}
          value={text}
          onChange={(e) => write(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={(e) => refuse(e, e.clipboardData)}
          maxLength={BUDDY_PRIVATE_ENVELOPE.textMax}
          rows={1}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          translate="no"
          aria-label={`Message ${name}`}
          placeholder={`Message ${name}`}
          className="h-[44px] min-h-[44px] w-full min-w-0 resize-none bg-transparent px-2 py-2.5 text-base outline-none sm:text-sm"
        />
        <IconButton icon={SendHorizontal} label="Send" solid disabled={!text.trim()} onClick={send} />
      </div>
    </div>
  );
}
