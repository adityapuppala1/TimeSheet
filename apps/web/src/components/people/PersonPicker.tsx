/**
 * One search-as-you-type person picker for every HR form that chooses a person (manager, the person leaving).
 * Searches the HR directory (hr:view; every active person, not scoped to a team), shows active people only, and says
 * "No one called '<query>'." when nothing matches. The chosen person shows as a row with a Clear button.
 */
import { useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { hrDirectoryKey, hrProfileApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { RequiredMark } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface PickedPerson {
  id: string;
  name: string;
}

export function PersonPicker({
  label,
  required = false,
  value,
  onChange,
  error,
  inputId,
  errorId,
  help,
  excludeId,
  showInitial = false,
  formatError,
  className
}: Readonly<{
  label: string;
  required?: boolean;
  value: PickedPerson | null;
  onChange: (p: PickedPerson | null) => void;
  error?: string | null;
  inputId?: string;
  errorId?: string;
  help?: string;
  /** A person never offered (e.g. a checklist's own subject). */
  excludeId?: string;
  /** List active people while the search box is empty (not just after 2 letters). */
  showInitial?: boolean;
  /** Turns a failed search into the message shown (default: a generic line). */
  formatError?: (error: unknown) => string;
  className?: string;
}>) {
  const auto = useId();
  const id = inputId ?? `${auto}-person`;
  const [search, setSearch] = useState("");
  const query = search.trim();
  const clearRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const wanted = query.length >= 2 ? query : "";
  const term = useDebouncedValue(wanted, 250);
  const listing = term !== "" || (showInitial && query === "");
  const people = useQuery({ queryKey: hrDirectoryKey(term, false), queryFn: () => hrProfileApi.directory({ search: term }), enabled: listing, retry: false });
  const candidates = (people.data?.items ?? []).filter((p) => p.status === "ACTIVE" && p.id !== excludeId).slice(0, showInitial ? 8 : 6);
  return (
    <div className={`grid min-w-0 gap-1.5 ${className ?? ""}`}>
      <Label id={`${id}-label`} htmlFor={value ? undefined : id}>
        {label}
        {required && <RequiredMark />}
      </Label>
      {value ? (
        <div role="group" aria-labelledby={`${id}-label`} className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm">
          <span className="min-w-0 break-words">{value.name}</span>
          <Button
            ref={clearRef}
            type="button"
            variant="outline"
            className="min-h-[44px]"
            onClick={() => {
              onChange(null);
              setTimeout(() => inputRef.current?.focus(), 0);
            }}
          >
            Clear
          </Button>
        </div>
      ) : (
        <>
          <Input
            ref={inputRef}
            id={id}
            type="search"
            autoComplete="off"
            placeholder="Search by name"
            aria-labelledby={`${id}-label`}
            aria-required={required ? "true" : undefined}
            aria-invalid={error ? true : undefined}
            aria-describedby={error && errorId ? errorId : undefined}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
          {query.length === 1 && <p className="text-xs text-muted-foreground">Type at least 2 letters.</p>}
          {listing && people.isLoading && <p className="text-sm text-muted-foreground">Searching...</p>}
          {listing && people.isError && (
            <p role="alert" className="text-sm text-destructive">
              {formatError ? formatError(people.error) : "Could not search. Try again."}
            </p>
          )}
          {term !== "" && term === wanted && people.data && candidates.length === 0 && <p className="text-sm text-muted-foreground">No one called &lsquo;{term}&rsquo;.</p>}
          {candidates.length > 0 && (
            <ul className="grid min-w-0 gap-1" aria-label="People">
              {candidates.map((p) => (
                <li key={p.id}>
                  <Button
                    type="button"
                    variant="outline"
                    className="min-h-[44px] w-full min-w-0 justify-start break-words text-left"
                    onClick={() => {
                      onChange({ id: p.id, name: p.name });
                      setSearch("");
                      setTimeout(() => clearRef.current?.focus(), 0);
                    }}
                  >
                    <span className="min-w-0">
                      {p.name}
                      {p.department && <span className="block text-xs font-normal text-muted-foreground">{p.department}</span>}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
