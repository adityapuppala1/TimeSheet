/**
 * WHAT: the translation of one message, below its bubble, for the person who asked. It says where the text goes, and starts with a press on "Translate". The
 * language is kept in this browser and chosen the next time.
 */
import { Languages } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { buddyLanguages, type BuddyAiReceiver, type BuddyLanguage, type BuddyMessageView, type BuddyTranslated } from "@timesheet/shared";
import { aiProblem, keepLanguage, keptLanguage } from "../../../lib/buddy/ai";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { Button } from "../../ui/button";
import { Lines, ProblemNote, Receiver, useReceiver } from "./parts";
import { useAsk } from "./use-ask";

const SELECT = "focus-ring h-[44px] min-w-[130px] flex-1 rounded-md border border-input bg-background px-2 text-foreground";
const Label = ({ children }: Readonly<{ children: ReactNode }>) => (
  <p className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
    <Languages className="h-4 w-4 shrink-0 text-(--buddy-ink)" aria-hidden="true" /> {children}
  </p>
);

export function Translation({ message, onClose }: Readonly<{ message: BuddyMessageView; onClose: () => void }>) {
  const { chatId, seq, html } = message;
  const { asked, ask, stop } = useAsk<BuddyTranslated>();
  const [language, setLanguage] = useState<BuddyLanguage>(() => keptLanguage() ?? "English");
  const [choosing, setChoosing] = useState(true);
  /** The text that was translated: an edited message needs a new one. */
  const [of, setOf] = useState(html);
  const box = useRef<HTMLDivElement>(null);
  const { receiver } = useReceiver();
  // The button that was pressed goes away with what it was part of: the focus stays with the translation, not on the page.
  const stay = () => box.current?.focus({ preventScroll: true });
  const translate = (to: BuddyLanguage, shown: BuddyAiReceiver) => {
    stay();
    keepLanguage(to);
    setChoosing(false);
    setOf(html);
    ask((signal) => buddyChatApi.translate({ chatId, seq, language: to, receiver: shown }, signal));
  };
  useEffect(() => box.current?.focus({ preventScroll: true }), []);

  const close = () => {
    stop();
    box.current?.closest<HTMLElement>("[data-message]")?.focus({ preventScroll: true });
    onClose();
  };
  const choose = () => {
    stay();
    stop();
    setChoosing(true);
  };
  let body;
  if (choosing) {
    body = (
      <>
        <Label>Translate with AI. Your choice is kept in this browser.</Label>
        <Receiver />
        <div className="flex flex-wrap gap-2">
          <select aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value as BuddyLanguage)} className={SELECT}>
            {buddyLanguages.map((one) => <option key={one}>{one}</option>)}
          </select>
          {receiver && <Button onClick={() => translate(language, receiver)}>Translate</Button>}
          <Button variant="ghost" onClick={close}>Cancel</Button>
        </div>
      </>
    );
  } else if (asked.state === "failed") {
    body = (
      <ProblemNote problem={aiProblem(asked.error, "The translation didn't work.", "The translation was removed.")} onAgain={(shown) => translate(language, shown)}>
        <Button variant="ghost" onClick={close}>Close</Button>
      </ProblemNote>
    );
  } else if (asked.state === "done" && of !== html) {
    body = (
      <>
        <Label>The message was changed after it was translated.</Label>
        <Receiver />
        <div className="flex flex-wrap gap-2">
          {receiver && <Button variant="outline" onClick={() => translate(language, receiver)}>Translate again</Button>}
          <Button variant="ghost" onClick={close}>Close</Button>
        </div>
      </>
    );
  } else if (asked.state === "done") {
    body = (
      <>
        <Label>Translated by AI. It can be wrong.</Label>
        <p className="wrap-anywhere whitespace-pre-line text-foreground" data-translation>{asked.answer.text}</p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={close}>Show less</Button>
          <Button variant="ghost" onClick={choose}>Change language</Button>
        </div>
      </>
    );
  } else {
    body = (
      <>
        <Label>Translating to {language}</Label>
        <div className="w-[220px] max-w-full"><Lines /></div>
        <Button variant="ghost" className="justify-self-start" onClick={close}>Cancel</Button>
      </>
    );
  }
  return (
    <div
      ref={box}
      role="group"
      aria-label="Translation"
      tabIndex={-1}
      aria-busy={asked.state === "running"}
      aria-live="polite"
      onClick={(event) => event.stopPropagation()}
      className="mt-1.5 grid max-w-[460px] gap-1.5 border-l-2 border-primary py-1 pl-2.5 text-left text-sm focus:outline-hidden"
    >
      {body}
    </div>
  );
}
