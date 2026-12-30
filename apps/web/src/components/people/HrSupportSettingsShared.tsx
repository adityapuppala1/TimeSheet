/** Shared by the Helpdesk, Private reports and Expenses settings: choosing several people, and a yes or no. */
import { useId, useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { PersonPicker, type PersonSource, type PickedPerson } from "./PersonPicker";

/** `source`: another list to search than the HR directory. */
export function PeopleList({ label, ids, names, onChange, disabled, source }: Readonly<{ source?: PersonSource;  label: string; ids: string[]; names: Record<string, string>; onChange: (ids: string[], added?: PickedPerson) => void; disabled: boolean }>) {
  // The picker is made again after each choice, so it is empty for the next one.
  const [turn, setTurn] = useState(0);
  return (
    <div className="grid min-w-0 gap-2">
      {ids.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-2" aria-label={`${label}, chosen`}>
          {ids.map((id) => (
            <li key={id} className="min-w-0 max-w-full">
              <Button type="button" variant="outline" className="h-auto min-h-[44px] max-w-full whitespace-normal break-words" disabled={disabled} aria-label={`Remove ${names[id] ?? "this person"} from ${label}`} onClick={() => onChange(ids.filter((x) => x !== id))}>
                {`${names[id] ?? "Unknown person"} ×`}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {!disabled && ids.length < 20 && (
        <PersonPicker
          key={turn}
          label={label}
          value={null}
          source={source}
          onChange={(p) => {
            if (!p) return;
            if (!ids.includes(p.id)) onChange([...ids, p.id], p);
            setTurn((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}

/** A switch with its name and what it does, boxed like ToggleRow on the other settings tabs. */
export function HrToggleRow({ id, label, hint, hintId, checked, disabled, onChange }: Readonly<{ id: string; label: ReactNode; hint?: ReactNode; hintId?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }>) {
  return (
    <div className="flex min-h-[44px] min-w-0 items-start gap-4 rounded-lg border border-border bg-muted/20 p-4 transition-colors hover:border-primary/30">
      <div className="min-w-0 flex-1">
        <Label htmlFor={id}>{label}</Label>
        {hint && <p id={hintId} className="mt-0.5 break-words text-xs leading-5 text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} aria-describedby={hintId} />
    </div>
  );
}

export function Toggle({ checked, onChange, children, disabled }: Readonly<{ checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean }>) {
  return <HrToggleRow id={useId()} label={children} checked={checked} disabled={disabled} onChange={onChange} />;
}
