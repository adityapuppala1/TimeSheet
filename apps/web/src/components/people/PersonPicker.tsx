/**
 * One search-as-you-type person picker for every HR form that chooses a person (manager, the person leaving).
 * Searches the HR directory (hr:view; every active person, not scoped to a team), shows active people only, and says
 * "No one called '<query>'." when nothing matches. The chosen person shows as a row with a Clear button.
 * A module whose people may not hold hr:view gives its own `source` instead (salary: components/salary/SalaryPerson).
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
  /** Only from a source that offers External accounts too. */
  external?: boolean;
}

/** Another list to search than the HR directory. It answers active and former people alike: what it offers may be chosen. */
export interface PersonSource {
  key: (term: string) => readonly unknown[];
  find: (term: string) => Promise<{ people: ReadonlyArray<PickedPerson & { detail: string | null }>; total: number }>;
}

/** The people a term finds: in the module's own source when it gives one, else in the HR directory (active people only). */
function usePeopleSearch(term: string, listing: boolean, source: PersonSource | undefined) {
  const directory = useQuery({ queryKey: hrDirectoryKey(term, false), queryFn: () => hrProfileApi.directory({ search: term }), enabled: listing && !source, retry: false });
  const other = useQuery({ queryKey: source?.key(term) ?? ["person-source"], queryFn: () => source!.find(term), enabled: listing && source !== undefined, retry: false });
  if (source) return { people: other, listed: other.data?.people ?? [], total: other.data?.total ?? 0 };
  const listed: Array<PickedPerson & { detail: string | null }> = (directory.data?.items ?? []).filter((p) => p.status === "ACTIVE").map((p) => ({ id: p.id, name: p.name, detail: p.department }));
  // The directory gives no "more people match" line, as before.
  return { people: directory, listed, total: 0 };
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
  source,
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
  source?: PersonSource;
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
  const { people, listed, total } = usePeopleSearch(term, listing, source);
  const candidates = listed.filter((p) => p.id !== excludeId).slice(0, showInitial ? 8 : 6);
  const more = total > candidates.length;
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
                      onChange(p.external ? { id: p.id, name: p.name, external: true } : { id: p.id, name: p.name });
                      setSearch("");
                      setTimeout(() => clearRef.current?.focus(), 0);
                    }}
                  >
                    <span className="min-w-0">
                      {p.name}
                      {p.detail && <span className="block text-xs font-normal text-muted-foreground">{p.detail}</span>}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {more && candidates.length > 0 && <p className="text-xs text-muted-foreground">More people match. Type more of the name.</p>}
        </>
      )}
    </div>
  );
}
