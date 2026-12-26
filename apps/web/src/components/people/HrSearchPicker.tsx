/** Search as you type and pick one. The caller says where the names come from. */
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { serverMessage } from "../../lib/payroll";
import { Button } from "../ui/button";
import { RequiredMark } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface Picked {
  id: string;
  name: string;
}

export function HrSearchPicker({ label, required = false, value, onChange, search, searchKey, error, help }: Readonly<{
  label: string;
  required?: boolean;
  value: Picked | null;
  onChange: (next: Picked | null) => void;
  search: (q: string) => Promise<Picked[]>;
  searchKey: string;
  error?: string;
  help?: string;
}>) {
  const id = useId();
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  const typed = text.trim();
  const wanted = typed.length >= 2 ? typed : "";
  const term = useDebouncedValue(wanted, 250);
  const found = useQuery({ queryKey: ["hr", "search", searchKey, term], queryFn: () => search(term), enabled: term !== "", retry: false });
  const described = [error ? `${id}-error` : "", help ? `${id}-help` : ""].filter(Boolean).join(" ") || undefined;
  const items = term === "" ? [] : (found.data ?? []);
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <Label id={`${id}-label`} htmlFor={value ? undefined : id}>
        {label}
        {required && <RequiredMark />}
      </Label>
      {value ? (
        <div role="group" aria-labelledby={`${id}-label`} className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border py-1 pl-3 pr-1 text-sm">
          <span className="min-w-0 break-words">{value.name}</span>
          <Button
            ref={clearRef}
            type="button"
            variant="ghost"
            className="min-h-[44px]"
            aria-label={`Clear ${label}`}
            aria-describedby={described}
            onClick={() => {
              onChange(null);
              setTimeout(() => inputRef.current?.focus(), 0);
            }}
          >
            Clear
          </Button>
        </div>
      ) : (
        <Input ref={inputRef} id={id} type="search" autoComplete="off" className="min-h-[44px]" placeholder="Type at least 2 letters" aria-invalid={error ? true : undefined} aria-describedby={described} value={text} onChange={(e) => setText(e.target.value)} />
      )}
      {!value && found.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(found.error, "Could not search. Try again.")}</p>}
      {!value && term !== "" && found.data && items.length === 0 && <p className="text-sm text-muted-foreground">No matches.</p>}
      {!value && items.length > 0 && (
        <ul className="grid min-w-0 gap-1" aria-label={`${label} matches`}>
          {items.map((item) => (
            <li key={item.id}>
              <Button
                type="button"
                variant="outline"
                className="h-auto min-h-[44px] w-full justify-start whitespace-normal break-words text-left"
                onClick={() => {
                  onChange(item);
                  setText("");
                  setTimeout(() => clearRef.current?.focus(), 0);
                }}
              >
                {item.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {help && <p id={`${id}-help`} className="text-xs text-muted-foreground">{help}</p>}
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
