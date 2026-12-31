/** Facts first; the fields to change them open in a sheet. The fields' state stays with the caller. */
import { Pencil } from "lucide-react";
import type { ReactNode } from "react";
import { HrSheet } from "../../people/ui";
import { Button } from "../../ui/button";

export function PhoneEditSheet({ label, open, onOpenChange, children }: Readonly<{ label: string; open: boolean; onOpenChange: (open: boolean) => void; children: ReactNode }>) {
  return (
    <>
      <Button type="button" variant="outline" className="min-h-[48px] w-full" onClick={() => onOpenChange(true)}>
        <Pencil className="mr-1.5 size-4" aria-hidden="true" />
        {label}
      </Button>
      <HrSheet open={open} onOpenChange={onOpenChange} title={label}>
        <div className="grid min-w-0 gap-4">{children}</div>
      </HrSheet>
    </>
  );
}
