/** Ask AI in the phone design: the conversation fills the screen, the field stands on the bottom menu (and on the keyboard), history lies in a sheet. */
import { ChevronRight, History, Loader2, MessageCircleQuestion, Send } from "lucide-react";
import { useRef, useState, type ReactNode, type Ref, type KeyboardEvent, type UIEvent } from "react";
import type { AiAskExchangeRow } from "../../../services/api";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Textarea } from "../../ui/textarea";
import { useFillHeight } from "../../buddy/use-fill-height";
import { PhoneItem, PhoneList, PhoneSection } from "../kit";
import "./ask.css";

// The privacy words, said once for the computer and the phone.
export function AskWrites() {
  return (
    <>
      Reads this workspace as you. The one thing it writes is a <em>draft</em> timesheet entry — you review and submit it.
    </>
  );
}
export const ASK_RECEIPTS = "Answers show the tools consulted, the model, tokens, cost and time. Ratings feed the workspace's AI quality datasets.";

export function PhoneSuggestions({ suggestions, onPick }: Readonly<{ suggestions: string[]; onPick: (q: string) => void }>) {
  return (
    <>
      <p className="ask-lead">Live answers from your tickets, timesheets, changes and people. What it can reach depends on your role.</p>
      <PhoneSection title="You could ask">
        <PhoneList>
          {suggestions.map((s) => (
            <PhoneItem key={s} icon={MessageCircleQuestion} title={s} onClick={() => onPick(s)} />
          ))}
        </PhoneList>
      </PhoneSection>
    </>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

interface Props {
  rows: AiAskExchangeRow[];
  feed: ReactNode;
  feedRef: Ref<HTMLDivElement>;
  onFeedScroll: (e: UIEvent) => void;
  chips: ReactNode;
  context: ReactNode;
  slash: ReactNode;
  /** Answer style, what it can do, clear history. */
  options: ReactNode;
  dialog: ReactNode;
  prompt: string;
  setPrompt: (value: string) => void;
  onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  promptRef: Ref<HTMLTextAreaElement>;
  onSend: () => void;
  sending: boolean;
}

export function PhoneAsk({ rows, feed, feedRef, onFeedScroll, chips, context, slash, options, dialog, prompt, setPrompt, onKeyDown, promptRef, onSend, sending }: Readonly<Props>) {
  const box = useRef<HTMLDivElement>(null);
  const fill = useFillHeight(box);
  const [open, setOpen] = useState(false);
  const show = (id: string) => {
    setOpen(false);
    setTimeout(() => box.current?.querySelector(`[data-exchange="${id}"]`)?.scrollIntoView({ block: "start" }), 250);
  };
  return (
    <div ref={box} className="ask-phone" {...fill}>
      {dialog}
      <header className="ask-head">
        <div className="min-w-0 flex-1">
          <h1>Ask AI</h1>
          <p><AskWrites /></p>
        </div>
        <Button variant="outline" size="icon" className="size-[44px]" aria-label="History and options" onClick={() => setOpen(true)}>
          <History className="size-5" aria-hidden="true" />
        </Button>
      </header>
      <div ref={feedRef} onScroll={onFeedScroll} className="ask-feed" data-no-pull>
        {feed}
      </div>
      <div className="ask-composer">
        {chips}
        {context}
        <div className="relative">
          {slash}
          <div className="ask-field">
            <Textarea ref={promptRef} rows={1} value={prompt} onChange={(e) => setPrompt(e.target.value)} onKeyDown={onKeyDown} placeholder="Ask in your own words" aria-label="Ask AI" />
            <Button variant="ai" size="icon" className="size-[44px] shrink-0" onClick={onSend} disabled={prompt.trim().length < 3 || sending} aria-label="Ask">
              {sending ? <Loader2 className="size-5 animate-spin" aria-hidden="true" /> : <Send className="size-5" aria-hidden="true" />}
            </Button>
          </div>
        </div>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle>History and options</SheetTitle>
            <SheetDescription>{ASK_RECEIPTS}</SheetDescription>
          </SheetHeader>
          <div className="ask-options">{options}</div>
          <PhoneSection title="Earlier questions">
            {rows.length === 0 ? (
              <p className="ask-lead">Nothing asked yet.</p>
            ) : (
              <ul className="phone-list">
                {[...rows].reverse().map((r) => (
                  <li key={r.id}>
                    <button type="button" className="phone-item focus-ring" onClick={() => show(r.id)}>
                      <span className="min-w-0 flex-1">
                        <span className="phone-item-title line-clamp-2">{r.prompt}</span>
                        <span className="phone-item-text">{when(r.createdAt)}{r.error ? ", failed" : ""}</span>
                      </span>
                      <ChevronRight aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </PhoneSection>
        </SheetContent>
      </Sheet>
    </div>
  );
}
