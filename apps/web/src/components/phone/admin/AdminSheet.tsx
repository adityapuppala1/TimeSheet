/** A sheet from the bottom with a title, for the admin pages of the phone design. */
import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import "./admin.css";

export function AdminSheet({ open, onClose, title, text, children }: Readonly<{ open: boolean; onClose: () => void; title: ReactNode; text?: ReactNode; children: ReactNode }>) {
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="pa-sheet">
        <SheetHeader className="mb-3 pr-10 text-left">
          <SheetTitle className="break-words">{title}</SheetTitle>
          <SheetDescription className={text ? "break-words" : "sr-only"}>{text ?? title}</SheetDescription>
        </SheetHeader>
        <div className="pa-sheet-body">{children}</div>
      </SheetContent>
    </Sheet>
  );
}
