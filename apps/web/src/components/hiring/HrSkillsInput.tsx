/** Must-have skills as removable chips. Enter or a comma adds; focus stays where the next action is. */
import { X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { addSkills } from "../../lib/hr-requisitions";
import { Button } from "../ui/button";
import { RequiredMark } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export function HrSkillsInput({ value, onChange, error, label = "Must-have skills", required = true }: Readonly<{ value: string[]; onChange: (next: string[]) => void; error?: string; label?: string; required?: boolean }>) {
  const id = useId();
  const [text, setText] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const commit = (typed: string) => {
    setText("");
    if (typed.trim()) onChange(addSkills(value, typed));
  };
  const remove = (index: number) => {
    onChange(value.filter((_, i) => i !== index));
    // The chip that moves into this place, else the box.
    setTimeout(() => {
      const next = listRef.current?.querySelectorAll("button")[index];
      (next ?? inputRef.current)?.focus();
    }, 0);
  };
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>
        {label}
        {required && <RequiredMark />}
      </Label>
      {value.length > 0 && (
        <ul ref={listRef} className="flex min-w-0 flex-wrap gap-2" aria-label="Skills added">
          {value.map((skill, i) => (
            <li key={skill} className="flex min-w-0 items-center gap-1 rounded-md border border-border pl-3 text-sm">
              <span className="min-w-0 break-words">{skill}</span>
              <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove ${skill}`} onClick={() => remove(i)}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Input
        ref={inputRef}
        id={id}
        className="min-h-[44px]"
        maxLength={200}
        aria-required={required ? "true" : undefined}
        aria-invalid={error ? true : undefined}
        aria-describedby={[`${id}-help`, error ? `${id}-error` : ""].filter(Boolean).join(" ")}
        value={text}
        onChange={(e) => (e.target.value.includes(",") ? commit(e.target.value) : setText(e.target.value))}
        onBlur={() => commit(text)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          commit(text);
        }}
      />
      <p id={`${id}-help`} className="text-xs text-muted-foreground">Press Enter or type a comma after each skill.</p>
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}
