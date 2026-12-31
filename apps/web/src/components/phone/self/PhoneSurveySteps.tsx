/** One question at a time, with how far one is. The answers stay with the form: they are sent once, at the end, as on the desktop. */
import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "../../ui/button";
import "./self.css";

interface Props {
  total: number;
  at: number;
  onAt: (at: number) => void;
  sending: boolean;
  onSend: () => void;
  problem: ReactNode;
  children: ReactNode;
}

export function PhoneSurveySteps({ total, at, onAt, sending, onSend, problem, children }: Readonly<Props>) {
  const last = at >= total - 1;
  const words = `Question ${at + 1} of ${total}`;
  // Next, Back and the jump to a missing answer take the button from under the focus: it goes to the question, which is then read.
  const question = useRef<HTMLDivElement>(null);
  const was = useRef(at);
  useEffect(() => {
    if (was.current === at) return;
    was.current = at;
    question.current?.focus();
  }, [at]);
  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid gap-1">
        <p className="text-sm text-muted-foreground" aria-live="polite">{words}</p>
        <div className="self-bar" aria-hidden="true"><i style={{ width: `${((at + 1) / Math.max(1, total)) * 100}%` }} /></div>
      </div>
      <div ref={question} tabIndex={-1} role="group" aria-label={words} className="focus-ring min-w-0 rounded-md">{children}</div>
      {problem}
      <div className="flex gap-2">
        {at > 0 && <Button type="button" variant="outline" className="min-h-[48px] flex-1" onClick={() => onAt(at - 1)}>Back</Button>}
        {/* Keys keep the two apart: a press on Next must not become a press on Send. */}
        {last ? (
          <Button key="send" type="button" className="min-h-[48px] flex-[2]" disabled={sending} onClick={onSend}>{sending ? "Sending..." : "Send my answers"}</Button>
        ) : (
          <Button key="next" type="button" className="min-h-[48px] flex-[2]" onClick={() => onAt(at + 1)}>Next</Button>
        )}
      </div>
    </div>
  );
}
