/** Things a person has, one row each in the phone design; what more there is to see and do about one opens in a sheet. */
import type { LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { HrSheet } from "../../people/ui";
import { PhoneItem, PhoneList, type Tone } from "../kit";
import "./me.css";

export interface SheetRow {
  id: string;
  icon: LucideIcon;
  tone?: Tone;
  title: string;
  text?: string;
  /** Where it stands, under the text: beside it there is no room on a narrow phone. */
  state?: ReactNode;
  body: ReactNode;
}

export function RowsWithSheet({ label, rows }: Readonly<{ label: string; rows: SheetRow[] }>) {
  const [open, setOpen] = useState<string | null>(null);
  const row = rows.find((r) => r.id === open);
  return (
    <>
      <PhoneList label={label}>
        {rows.map((r) => (
          <PhoneItem key={r.id} icon={r.icon} tone={r.tone} title={r.title} text={<>{r.text}{r.state && <span className="pm-state">{r.state}</span>}</>} onClick={() => setOpen(r.id)} />
        ))}
      </PhoneList>
      {row && (
        <HrSheet open onOpenChange={(o) => !o && setOpen(null)} title={row.title} description={row.text}>
          <div className="grid min-w-0 gap-3">{row.body}</div>
        </HrSheet>
      )}
    </>
  );
}
