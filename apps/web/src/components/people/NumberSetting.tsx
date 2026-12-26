/** A whole number in a settings form. An empty field is not a number, so saving says what to enter. */
import { Input } from "../ui/input";
import { HrField } from "./hr-org-ui";

export function NumberSetting({ label, help, min, max, value, disabled, onChange }: Readonly<{ label: string; help?: string; min: number; max: number; value: number; disabled?: boolean; onChange: (value: number) => void }>) {
  const wrong = !Number.isInteger(value) || value < min || value > max;
  return (
    <HrField label={label} help={help} error={wrong ? `Enter ${min} to ${max}.` : undefined}>
      {(p) => <Input {...p} type="number" inputMode="numeric" min={min} max={max} className="min-h-[44px] sm:max-w-32" disabled={disabled} value={Number.isNaN(value) ? "" : value} onChange={(e) => onChange(e.target.value === "" ? Number.NaN : Number(e.target.value))} />}
    </HrField>
  );
}
