/** The parts of punching in that look different on a phone: the shift and the privacy sentence, and the calm "Punched in" on the dark ground. */
import { Check, Clock, MapPin } from "lucide-react";
import { shiftSummary, type ShiftRow } from "../../attendance/Shifts";
import { PhoneItem, PhoneList, Note } from "../kit";
import "./time.css";

type Shift = Pick<ShiftRow, "name" | "startMinute" | "endMinute" | "breakMinutes" | "graceMinutes" | "workingDays">;

export function PunchPlace({ shift, location }: Readonly<{ shift?: Shift | null; location: boolean }>) {
  return (
    <>
      {shift && (
        <PhoneList label="Your shift">
          <PhoneItem icon={Clock} tone="plain" title={shift.name} text={shiftSummary(shift)} />
        </PhoneList>
      )}
      {location && <Note icon={MapPin}>Your location is saved with this punch.</Note>}
    </>
  );
}

export function PunchDonePhone({ time, siteLabel, lateText, onDone }: Readonly<{ time: string; siteLabel?: string | null; lateText: string; onDone?: () => void }>) {
  return (
    <div className="pt-done" role="status" aria-live="polite">
      <span className="pt-done-mark" aria-hidden="true">
        <Check />
      </span>
      <h3>Punched in{time ? `, ${time}` : ""}</h3>
      {siteLabel && <p data-testid="punch-site">{siteLabel}</p>}
      <p>{lateText}</p>
      {onDone && (
        <button type="button" className="focus-ring" onClick={onDone}>
          Close
        </button>
      )}
    </div>
  );
}
