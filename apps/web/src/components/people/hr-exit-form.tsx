/** Small form pieces the exit and retention dialogs share, so they cannot drift apart (radio rows, rehire, errors). */
import type { ReactNode } from "react";

export const EXIT_SHEET = "min-w-0 max-md:left-0 max-md:top-0 max-md:h-dvh max-md:max-h-none max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none sm:max-w-lg";
export const EXIT_SELECT = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

export const REHIRE_OPTIONS = [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
  { value: "unset", label: "Not decided" }
] as const;
export type RehireChoice = (typeof REHIRE_OPTIONS)[number]["value"];
export const rehireValue = (r: RehireChoice): boolean | null => {
  if (r === "unset") return null;
  return r === "yes";
};

export function FieldError({ id, message }: Readonly<{ id: string; message: string | null }>) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="text-sm text-destructive">
      {message}
    </p>
  );
}

export interface RadioChoice<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

/** A fieldset of 44px radio rows. `columns` puts short choices side by side from sm up. */
export function RadioField<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
  error,
  errorId,
  columns = false
}: Readonly<{ legend: ReactNode; name: string; value: T | null; options: readonly RadioChoice<T>[]; onChange: (v: T) => void; error?: string | null; errorId?: string; columns?: boolean }>) {
  return (
    <fieldset className="grid min-w-0 gap-1.5">
      <legend className="text-sm font-medium">{legend}</legend>
      <div role="radiogroup" aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} className={columns ? "grid min-w-0 gap-1 sm:grid-cols-3" : "grid min-w-0 gap-1"}>
        {options.map((o) => (
          <label key={o.value} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2 rounded-md border border-border px-3 py-1 text-sm">
            <input type="radio" name={name} value={o.value} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span className="min-w-0 break-words">
              {o.label}
              {o.hint && <span className="block text-xs text-muted-foreground">{o.hint}</span>}
            </span>
          </label>
        ))}
      </div>
      {error && errorId && <FieldError id={errorId} message={error} />}
    </fieldset>
  );
}
