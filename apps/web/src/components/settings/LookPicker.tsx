/** WHAT: the choice between the looks of the phone design, each with a small picture in its own colours. Used in the profile and in Workspace settings. */
import { PHONE_LOOKS, PHONE_LOOK_LABELS, type PhoneLook } from "@timesheet/shared";
import { useId, useRef, type KeyboardEvent } from "react";
import { cn } from "../../lib/utils";

/** Fixed colours: the picture shows the look, not the theme this page is in. */
const PICTURE: Readonly<Record<PhoneLook, { page: string; main: string; mark: string; corner: number; hint: string }>> = {
  professional: { page: "#f2f5f6", main: "#0a6b78", mark: "#ffb224", corner: 3, hint: "Teal, thin icons" },
  classic: { page: "#f1f3f7", main: "#14203a", mark: "#ffc233", corner: 5, hint: "Navy and yellow, round letters" }
};

function Picture({ look }: { look: PhoneLook }) {
  const { page, main, mark, corner } = PICTURE[look];
  return (
    <svg viewBox="0 0 36 56" className="h-14 w-9 shrink-0" aria-hidden="true">
      <rect x="0.5" y="0.5" width="35" height="55" rx="6" fill={page} stroke={main} />
      <rect x="4" y="6" width="28" height="15" rx={corner} fill={main} />
      <circle cx="26" cy="13.5" r="3" fill={mark} />
      <rect x="4" y="25" width="28" height="8" rx={corner} fill="#fff" />
      <rect x="4" y="36" width="28" height="8" rx={corner} fill="#fff" />
      <rect x="12" y="48" width="12" height="3" rx="1.5" fill={main} />
    </svg>
  );
}

export function LookPicker({ label, value, disabled = false, busy = false, onChange }: { label: string; value: PhoneLook; disabled?: boolean; busy?: boolean; onChange: (look: PhoneLook) => void }) {
  const id = useId();
  const buttons = useRef<Partial<Record<PhoneLook, HTMLButtonElement | null>>>({});
  const choose = (look: PhoneLook) => {
    if (!disabled && !busy && look !== value) onChange(look);
  };
  // One stop for the Tab key, arrows between the choices, as in any group of radio buttons.
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step || disabled) return;
    event.preventDefault();
    // The choice does not move while the last one is being saved, so the focus stays with it.
    if (busy) return;
    const next = PHONE_LOOKS[(PHONE_LOOKS.indexOf(value) + step + PHONE_LOOKS.length) % PHONE_LOOKS.length]!;
    choose(next);
    buttons.current[next]?.focus();
  };
  return (
    <div className="grid gap-2">
      <p id={id} className="text-sm font-medium">{label}</p>
      <div role="radiogroup" aria-labelledby={id} aria-disabled={disabled} onKeyDown={onKeyDown} className="grid gap-2 min-[420px]:grid-cols-2">
        {PHONE_LOOKS.map((look) => (
          <button
            key={look}
            ref={(node) => { buttons.current[look] = node; }}
            type="button"
            role="radio"
            aria-checked={value === look}
            aria-disabled={disabled}
            tabIndex={value === look ? 0 : -1}
            onClick={() => choose(look)}
            className={cn(
              "flex min-h-[44px] items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors",
              "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              value === look ? "border-primary bg-primary/10" : "border-border",
              disabled ? "cursor-default" : value !== look && "hover:bg-muted/60"
            )}
          >
            <Picture look={look} />
            <span className="min-w-0">
              <span className="block text-sm font-medium">{PHONE_LOOK_LABELS[look]}</span>
              <span className="block text-xs text-muted-foreground">{PICTURE[look].hint}</span>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
