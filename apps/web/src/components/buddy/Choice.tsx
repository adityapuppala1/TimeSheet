/** WHAT: a label over one of the app's drop-down lists. `""` stands for nothing chosen yet, and shows the placeholder. */
import { useId } from "react";
import { cn } from "../../lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

export function Choice<T extends string>({ label, value, options, placeholder, onChange, className }: Readonly<{ label: string; value: T | ""; options: readonly { value: T; label: string }[]; placeholder?: string; onChange: (value: T) => void; className?: string }>) {
  const id = useId();
  return (
    <div className={cn("grid min-w-0 content-start gap-1", className)}>
      <span id={`${id}-label`} className="text-sm font-semibold">{label}</span>
      <Select value={value} onValueChange={(next) => next && onChange(next as T)}>
        <SelectTrigger id={id} aria-labelledby={`${id}-label ${id}`} className="min-w-0">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value} className="min-h-[44px]">{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
