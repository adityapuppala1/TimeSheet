/** A choice of one, in a sheet from the bottom. */
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import "./ticket.css";

export interface PickOption {
  value: string;
  label: string;
  note?: string;
  mark?: ReactNode;
}

export function PickSheet({ open, title, value, options, empty = "Nothing to choose from.", onPick, onClose }: Readonly<{ open: boolean; title: string; value: string; options: PickOption[]; empty?: string; onPick: (value: string) => void; onClose: () => void }>) {
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent side="bottom" className="ptk-pick overflow-y-auto">
        <SheetHeader className="text-left">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="sr-only">Choose one.</SheetDescription>
        </SheetHeader>
        {options.length === 0 && <p className="py-3 text-muted-foreground">{empty}</p>}
        <ul>
          {options.map((o) => (
            <li key={o.value}>
              <button
                type="button"
                className="focus-ring"
                aria-pressed={o.value === value}
                onClick={() => {
                  onClose();
                  if (o.value !== value) onPick(o.value);
                }}
              >
                {o.mark}
                <span className="min-w-0 flex-1">
                  <span className="phone-item-title">{o.label}</span>
                  {o.note && <span className="phone-item-text">{o.note}</span>}
                </span>
                {o.value === value && <Check aria-hidden="true" className="size-5 shrink-0 text-primary" />}
              </button>
            </li>
          ))}
        </ul>
      </SheetContent>
    </Sheet>
  );
}
