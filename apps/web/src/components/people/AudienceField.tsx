/** Who an announcement or a survey is for: everybody, or some departments, sites or roles, with how many people that is today. */
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { HR_AUDIENCE_KIND_LABELS, HR_AUDIENCE_NOTE, HR_AUDIENCE_ROLE_NOTE, hrAudienceKinds, type HrAudience, type HrAudienceChoice, type HrAudienceKind, type HrAudienceOptions } from "@timesheet/shared";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { HrField, HR_SELECT_CLASS } from "./hr-org-ui";

const choicesOf = (options: HrAudienceOptions, kind: HrAudienceKind): readonly HrAudienceChoice[] => ({ ALL: [], DEPARTMENT: options.departments, SITE: options.sites, ROLE: options.roles })[kind];
const EMPTY: Record<HrAudienceKind, string> = { ALL: "", DEPARTMENT: "There are no departments yet. Add them on the Organisation page.", SITE: "There are no sites yet. Add them in the attendance settings.", ROLE: "" };

interface Props {
  value: HrAudience;
  onChange: (audience: HrAudience) => void;
  options: HrAudienceOptions;
  /** How many people it is today. */
  count: (audience: HrAudience) => Promise<number>;
  error?: string;
  disabled?: boolean;
}

export function AudienceField({ value, onChange, options, count, error, disabled = false }: Readonly<Props>) {
  const complete = value.kind === "ALL" || value.ids.length > 0;
  const people = useQuery({ queryKey: ["hr", "audience-count", value], queryFn: () => count(value), enabled: complete, staleTime: 30_000, retry: false });
  const choices = choicesOf(options, value.kind);
  const errorId = useId();
  const tick = (id: string, on: boolean) => onChange({ ...value, ids: on ? [...value.ids, id] : value.ids.filter((x) => x !== id) });
  return (
    <div className="grid min-w-0 gap-2">
      <HrField label="Who is it for?" required help={HR_AUDIENCE_NOTE}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} disabled={disabled} value={value.kind} onChange={(e) => onChange({ kind: e.target.value as HrAudienceKind, ids: [] })}>
            {hrAudienceKinds.map((k) => <option key={k} value={k}>{HR_AUDIENCE_KIND_LABELS[k]}</option>)}
          </select>
        )}
      </HrField>
      {value.kind !== "ALL" && choices.length === 0 && EMPTY[value.kind] && <p className="text-sm text-muted-foreground">{EMPTY[value.kind]}</p>}
      {choices.length > 0 && (
        <fieldset className="max-h-56 min-w-0 overflow-y-auto rounded-lg border border-border px-3 py-1" aria-describedby={error ? errorId : undefined}>
          <legend className="sr-only">{HR_AUDIENCE_KIND_LABELS[value.kind]}</legend>
          {choices.map((c) => <Choice key={c.id} choice={c} checked={value.ids.includes(c.id)} disabled={disabled} onChange={(on) => tick(c.id, on)} />)}
        </fieldset>
      )}
      {value.kind === "ROLE" && <p className="text-sm text-muted-foreground">{HR_AUDIENCE_ROLE_NOTE}</p>}
      {error && <p id={errorId} role="alert" className="text-sm text-destructive">{error}</p>}
      <p className="min-h-5 text-sm" aria-live="polite">{complete && people.data !== undefined ? peopleText(people.data) : ""}</p>
    </div>
  );
}
const peopleText = (n: number) => (n === 1 ? "1 person today." : `${n} people today.`);

function Choice({ choice, checked, disabled, onChange }: Readonly<{ choice: HrAudienceChoice; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }>) {
  const id = useId();
  return (
    <div className="flex min-h-[44px] min-w-0 items-center gap-3">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={(v) => onChange(v === true)} />
      <Label htmlFor={id} className="min-w-0 flex-1 break-words py-3 font-normal">{choice.name}</Label>
    </div>
  );
}
