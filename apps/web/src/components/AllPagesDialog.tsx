/**
 * "All pages": everything the short menu leaves out, in the menu's own groups, with a field to find one and a pin on each. The rows
 * are the sidebar's (passed in), so a page looks and counts the same wherever it is listed.
 */
import { Pin, Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { findPages } from "../lib/daily-nav";
import { cn } from "../lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

export interface ListedPage {
  to: string;
  section?: string;
}

export function PinButton({ label, pinned, onClick }: Readonly<{ label: string; pinned: boolean; onClick: () => void }>) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={pinned}
      aria-label={`Pin ${label}`}
      title={pinned ? "Unpin from the menu" : "Pin to the menu"}
      className={cn("focus-ring grid size-9 shrink-0 place-items-center rounded-md transition hover:bg-muted pointer-coarse:size-11", pinned ? "text-primary" : "text-muted-foreground/60 hover:text-foreground")}
    >
      <Pin aria-hidden="true" className={cn("size-4", pinned && "fill-current")} />
    </button>
  );
}

interface Props<T extends ListedPage> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: T[];
  sections: string[];
  labelOf: (item: T) => string;
  row: (item: T, close: () => void) => ReactNode;
  /** The daily pages are in the menu already, so they carry no pin. */
  daily: ReadonlySet<string>;
  pins: string[];
  onPin: (to: string) => void;
}

export function AllPagesDialog<T extends ListedPage>({ open, onOpenChange, items, sections, labelOf, row, daily, pins, onPin }: Readonly<Props<T>>) {
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const found = findPages(items, text, (item) => `${labelOf(item)} ${item.section ?? ""}`);
  const change = (next: boolean) => {
    if (!next) setText("");
    onOpenChange(next);
  };
  const close = () => change(false);
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogContent className="w-[min(96vw,60rem)] max-w-none content-start gap-3 p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>All pages</DialogTitle>
          <DialogDescription>Everything you can open. Pin a page to keep it in the menu.</DialogDescription>
        </DialogHeader>
        <form
          className="relative"
          onSubmit={(e) => {
            // Enter opens the first page found.
            e.preventDefault();
            if (!text.trim() || !found[0]) return;
            close();
            void navigate(found[0].to);
          }}
        >
          <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="h-11 pl-9" placeholder="Find a page" aria-label="Find a page" value={text} onChange={(e) => setText(e.target.value)} />
        </form>
        {found.length === 0 && (
          <p role="status" className="py-6 text-center text-muted-foreground">No page has “{text.trim()}” in its name.</p>
        )}
        <nav aria-label="All pages" className="gap-4 sm:columns-2 lg:columns-3">
          {[undefined, ...sections].map((section) => {
            const rows = found.filter((item) => item.section === section);
            if (rows.length === 0) return null;
            return (
              <section key={section ?? "first"} className="mb-3 grid break-inside-avoid gap-0.5">
                {section && <h3 className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{section}</h3>}
                {rows.map((item) => (
                  <div key={item.to} className="flex items-center gap-1">
                    <div className="grid min-w-0 flex-1">{row(item, close)}</div>
                    {daily.has(item.to) ? (
                      <span aria-hidden="true" className="size-9 shrink-0 pointer-coarse:size-11" />
                    ) : (
                      <PinButton label={labelOf(item)} pinned={pins.includes(item.to)} onClick={() => onPin(item.to)} />
                    )}
                  </div>
                ))}
              </section>
            );
          })}
        </nav>
      </DialogContent>
    </Dialog>
  );
}
