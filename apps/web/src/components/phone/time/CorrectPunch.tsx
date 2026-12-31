/**
 * Correct a punch, as a sheet: two times set with the phone's own picker, the shift's times as quick choices, the reason, and Send.
 * What may be asked, and the sending, stay in Regularization.tsx; this only draws them.
 */
import { Info, Send } from "lucide-react";
import { durationText } from "../../../lib/attendance-status";
import { Button } from "../../ui/button";
import { Label } from "../../ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Textarea } from "../../ui/textarea";
import { Note } from "../kit";
import { longDay, shiftTimes, spanMinutes } from "./model";
import "./time.css";

interface Props {
  date: string;
  shift: { startMinute: number; endMinute: number; workingDays: number[] } | null | undefined;
  inTime: string;
  outTime: string;
  reason: string;
  setIn: (value: string) => void;
  setOut: (value: string) => void;
  setReason: (value: string) => void;
  ready: boolean;
  sending: boolean;
  onSend: () => void;
  onClose: () => void;
}

function TimeField({ id, label, value, onChange, quick, quickLabel, hint, required }: Readonly<{ id: string; label: string; value: string; onChange: (v: string) => void; quick?: string; quickLabel: string; hint?: string; required?: boolean }>) {
  return (
    <div className="pt-time">
      <Label htmlFor={id}>{label}</Label>
      <input id={id} type="time" required={required} value={value} onChange={(e) => onChange(e.target.value)} className="focus-ring rounded-lg border border-input bg-background" aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && (
        <p id={`${id}-hint`} className="text-center text-sm text-muted-foreground" aria-live="polite">
          {hint}
        </p>
      )}
      {quick && (
        <div className="pt-quick">
          <button type="button" className="focus-ring" aria-pressed={value === quick} onClick={() => onChange(quick)}>
            {quick}, {quickLabel}
          </button>
        </div>
      )}
    </div>
  );
}

export function CorrectPunch({ date, shift, inTime, outTime, reason, setIn, setOut, setReason, ready, sending, onSend, onClose }: Readonly<Props>) {
  const quick = shiftTimes(shift, date);
  const span = spanMinutes(inTime, outTime);
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="bottom" className="overflow-y-auto">
        <SheetHeader className="text-left">
          <SheetTitle>Correct a punch</SheetTitle>
          <SheetDescription>{longDay(date)}</SheetDescription>
        </SheetHeader>
        <div className="mt-4 grid gap-3">
          <TimeField id={`reg-in-${date}`} label="Punch-in" value={inTime} onChange={setIn} quick={quick?.start} quickLabel="start of shift" required />
          <TimeField
            id={`reg-out-${date}`}
            label="Punch-out (optional)"
            value={outTime}
            onChange={setOut}
            quick={quick?.end}
            quickLabel="end of shift"
            hint={span != null ? `${durationText(span)} after you came in at ${inTime}` : undefined}
          />
          <div className="grid gap-1.5">
            <Label htmlFor={`reg-reason-${date}`}>Reason</Label>
            <Textarea id={`reg-reason-${date}`} rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="For example: forgot to punch out before leaving" />
          </div>
          <Note icon={Info}>Only you and the person who decides see this. Approving replaces that day's punch; the original stays in the history.</Note>
        </div>
        <div className="pt-foot">
          <Button type="button" disabled={!ready} onClick={onSend}>
            <Send aria-hidden="true" />
            {sending ? "Sending…" : "Send request"}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
