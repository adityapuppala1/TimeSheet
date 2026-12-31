/** "Who's in" on a phone: the statuses as chips, the search, and the day, view and team filters in a sheet. */
import { SlidersHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "../../ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Chips } from "../kit";
import "./team.css";

export function PhoneWhosInChoices({ status, onStatus, tiles, search, date, today, children }: Readonly<{
  /** Null on the map, which has no status tiles. */
  status: string | null;
  onStatus: (value: string) => void;
  tiles: { value: string; label: string; count: number }[];
  search: ReactNode;
  date: string;
  today: boolean;
  children: ReactNode;
}>) {
  const [open, setOpen] = useState(false);
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
  return (
    <>
      {status && <Chips label="Filter by status" value={status} onChange={onStatus} options={[{ value: "ALL", label: "All" }, ...tiles]} />}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {search}
        <Button variant="outline" className="min-h-[44px]" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <SlidersHorizontal aria-hidden="true" />
          {today ? "Today" : day}
        </Button>
      </div>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="tm-sheet" aria-describedby={undefined}>
          <SheetHeader>
            <SheetTitle>Day, view and filters</SheetTitle>
          </SheetHeader>
          <div className="grid min-w-0 gap-3">
            {children}
            <Button className="min-h-[48px]" onClick={() => setOpen(false)}>Show the team</Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
