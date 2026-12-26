/** Who will interview: search by name, up to six, shown as removable chips. */
import { X } from "lucide-react";
import { useRef } from "react";
import { HR_INTERVIEWERS_MAX } from "@timesheet/shared";
import { hrOffersApi } from "../../services/hr-offers-api";
import { HrSearchPicker } from "../people/HrSearchPicker";
import { Button } from "../ui/button";

type Person = { id: string; name: string };
const search = async (q: string) => (await hrOffersApi.people(q)).map((p) => ({ id: p.id, name: p.name }));

export function HrInterviewerPicker({ value, onChange, error }: Readonly<{ value: Person[]; onChange: (next: Person[]) => void; error?: string }>) {
  const box = useRef<HTMLDivElement>(null);
  const focusSearch = () => setTimeout(() => box.current?.querySelector<HTMLInputElement>("input")?.focus(), 0);
  const full = value.length >= HR_INTERVIEWERS_MAX;
  return (
    <div ref={box} className="grid min-w-0 gap-1.5">
      {!full && (
        <HrSearchPicker
          label="Interviewers"
          required
          searchKey="interviewers"
          search={search}
          value={null}
          error={error}
          help={`Up to ${HR_INTERVIEWERS_MAX}. They need no HR role.`}
          onChange={(picked) => {
            if (picked && !value.some((x) => x.id === picked.id)) onChange([...value, picked]);
            focusSearch();
          }}
        />
      )}
      {full && <p className="text-xs text-muted-foreground">{`${HR_INTERVIEWERS_MAX} interviewers is the most.`}</p>}
      {/* Under the field, so that the names read as its answer and not as the one above it. */}
      {value.length > 0 && (
        <ul aria-label="Chosen interviewers" className="flex min-w-0 flex-wrap gap-2">
          {value.map((p) => (
            <li key={p.id} className="flex min-w-0 items-center gap-1 rounded-md border border-border pl-3 text-sm">
              <span className="min-w-0 break-words">{p.name}</span>
              <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove ${p.name}`} onClick={() => { onChange(value.filter((x) => x.id !== p.id)); focusSearch(); }}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
