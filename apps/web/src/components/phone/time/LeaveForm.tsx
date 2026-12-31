/**
 * Request leave on a phone: the type, the days on a calendar, what it leaves, everything the desktop form asks and warns about,
 * and Send at the foot. The state, the server preview and the sending stay in ApplyLeave (LeaveScreens.tsx).
 */
import { Check, Send } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { typeBalanceText } from "../../../lib/leave-ui";
import type { LeavePreview, LeaveTypeRow } from "../../../services/leave-api";
import { Button } from "../../ui/button";
import { Figures, PhoneFoot, Steps } from "../kit";
import { RangeCalendar } from "./RangeCalendar";
import "./time.css";

const round = (n: number) => Math.round(n * 100) / 100;

interface Props {
  types: LeaveTypeRow[];
  balances: Map<string, number>;
  typeId: string;
  onType: (id: string) => void;
  today: string;
  min: string;
  start: string;
  end: string;
  onPick: (start: string, end: string) => void;
  preview: LeavePreview | undefined;
  /** Halves, warnings and hints that belong to the chosen days. */
  daysExtra: ReactNode;
  summary: ReactNode;
  /** Purpose, reason, document. */
  rest: ReactNode;
  canSubmit: boolean;
  submitText: string;
  onSubmit: () => void;
}

export function LeaveForm({ types, balances, typeId, onType, today, min, start, end, onPick, preview, daysExtra, summary, rest, canSubmit, submitText, onSubmit }: Readonly<Props>) {
  return (
    <form
      className="pt-page grid gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div role="radiogroup" aria-label="Leave type" className="pt-types">
        {types.map((t) => {
          const left = balances.get(t.id);
          const empty = left !== undefined && left <= 0 && !t.allowNegative;
          return (
            <button key={t.id} type="button" role="radio" aria-checked={t.id === typeId} disabled={empty} className="focus-ring" onClick={() => onType(t.id)}>
              {t.name}
              <small>
                {typeBalanceText(left, empty)}
                {t.requiresApproval ? "" : " · approved automatically"}
              </small>
            </button>
          );
        })}
      </div>
      <RangeCalendar today={today} start={start} end={end} min={min} onPick={onPick} />
      {preview && preview.days > 0 && (
        <Figures
          of={[
            ...(preview.balanceAfter == null ? [] : [{ value: round(preview.balanceAfter), label: "days left after this" }]),
            { value: round(preview.days), label: preview.days === 1 ? "day requested" : "days requested" }
          ]}
        />
      )}
      {daysExtra}
      <div className="phone-card">{summary}</div>
      {rest}
      <PhoneFoot>
        <Button type="submit" disabled={!canSubmit}>
          <Send aria-hidden="true" />
          {submitText}
        </Button>
      </PhoneFoot>
    </form>
  );
}

/** After sending: what happened and what comes next. */
export function LeaveSent({ autoApproved, what, approver, onDone, onWithdraw, withdrawing }: Readonly<{ autoApproved: boolean; what: string; approver: string | null; onDone: () => void; onWithdraw: (() => void) | null; withdrawing: boolean }>) {
  // The form and its Send button are gone, so the focus goes to what took their place.
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return (
    <div className="pt-page">
      <div className="pt-sent" role="status">
        <span className="phone-tile" data-tone={autoApproved ? "good" : "main"}>
          {autoApproved ? <Check aria-hidden="true" /> : <Send aria-hidden="true" />}
        </span>
        <h2 ref={heading} tabIndex={-1} className="outline-none">
          {autoApproved ? "Leave approved" : "Request sent"}
        </h2>
        <p className="text-sm text-muted-foreground">{what}</p>
      </div>
      <div className="phone-card">
        <Steps
          of={
            autoApproved
              ? [
                  { state: "done", title: "Sent", text: "Just now" },
                  { state: "done", title: "Approved", text: "It is on your calendar." }
                ]
              : [
                  { state: "done", title: "Sent", text: "Just now" },
                  { state: "now", title: approver ? `${approver} decides` : "An admin will review it" },
                  { state: "next", title: "On your calendar", text: "After approval" }
                ]
          }
        />
      </div>
      <div className="mt-4 grid gap-2">
        <Button className="pt-wide" onClick={onDone}>
          Done
        </Button>
        {onWithdraw && (
          <Button variant="outline" className="pt-wide" disabled={withdrawing} onClick={onWithdraw}>
            {withdrawing ? "Withdrawing…" : "Withdraw"}
          </Button>
        )}
      </div>
    </div>
  );
}
