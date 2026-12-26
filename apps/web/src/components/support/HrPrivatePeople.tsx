/**
 * The people picker for private reports. Its own, not the HR directory picker: the name typed goes in a POST body, and
 * neither the words nor the answer stays in the cache once the page is left.
 */
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { serverMessage } from "../../lib/payroll";
import { HR_PRIVATE_KEY, PRIVATE_QUERY, hrPrivateApi } from "../../services/hr-private-api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface PrivatePerson {
  id: string;
  name: string;
  /** The sender gave this name, so it cannot be taken off. */
  fixed?: boolean;
}

export function HrPrivatePeople({ label, value, onChange, max = 10, error }: Readonly<{ label: string; value: PrivatePerson[]; onChange: (next: PrivatePerson[]) => void; max?: number; error?: string }>) {
  const id = useId();
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const wanted = text.trim().length >= 2 ? text.trim() : "";
  const term = useDebouncedValue(wanted, 300);
  const found = useQuery({ queryKey: [...HR_PRIVATE_KEY, "people", term], queryFn: () => hrPrivateApi.people(term), enabled: term !== "", ...PRIVATE_QUERY });
  const items = term === "" || wanted === "" ? [] : (found.data ?? []).filter((p) => !value.some((v) => v.id === p.id));
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {value.length > 0 && (
        <ul className="flex min-w-0 flex-wrap gap-2" aria-label={`${label}, chosen`}>
          {value.map((p) => (
            <li key={p.id} className="min-w-0 max-w-full">
              {p.fixed ? (
                <span className="flex min-h-[44px] items-center break-words rounded-md border border-border bg-muted px-3 text-sm">{`${p.name} (given by the sender)`}</span>
              ) : (
                <Button type="button" variant="outline" className="h-auto min-h-[44px] max-w-full whitespace-normal break-words" aria-label={`Remove ${p.name}`} onClick={() => onChange(value.filter((v) => v.id !== p.id))}>
                  {`${p.name} ×`}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {value.length < max && <Input ref={input} id={id} type="search" autoComplete="off" spellCheck={false} className="min-h-[44px]" placeholder="Type at least 2 letters" aria-invalid={error ? true : undefined} value={text} onChange={(e) => setText(e.target.value)} />}
      {found.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(found.error, "Could not search. Try again.")}</p>}
      {term !== "" && wanted === term && found.data && items.length === 0 && <p className="text-sm text-muted-foreground">No matches.</p>}
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-1" aria-label={`${label}, matches`}>
          {items.map((p) => (
            <li key={p.id}>
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-[44px] w-full justify-start whitespace-normal break-words text-left"
                onClick={() => {
                  onChange([...value, { id: p.id, name: p.name }]);
                  setText("");
                  setTimeout(() => input.current?.focus(), 0);
                }}
              >
                {p.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
