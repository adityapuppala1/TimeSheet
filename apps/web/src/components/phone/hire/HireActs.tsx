/** The main actions of a long or a hiring page: at the foot in the phone design, where they always were otherwise. */
import { useState, type ReactNode } from "react";
import { usePhoneFrame } from "../../../lib/phone-look";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "../../ui/sheet";
import { PhoneFoot } from "../kit";
import "./hire.css";

export function ActionBar({ className, children }: Readonly<{ className: string; children: ReactNode }>) {
  return usePhoneFrame() ? <PhoneFoot>{children}</PhoneFoot> : <div className={className}>{children}</div>;
}

/** A foot that a page fills later; while it is empty it is not there. */
export function SlotFoot({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="hire-slot">
      <PhoneFoot>{children}</PhoneFoot>
    </div>
  );
}

/** The actions that do not fit in the foot, one tap away. Choosing one closes the sheet. */
export function MoreActs({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" aria-haspopup="dialog" onClick={() => setOpen(true)}>More</Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="hire-more">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="sr-only">More actions</SheetDescription>
          <div role="group" aria-label="Actions" className="hire-more-list" onClick={() => setOpen(false)}>{children}</div>
        </SheetContent>
      </Sheet>
    </>
  );
}
