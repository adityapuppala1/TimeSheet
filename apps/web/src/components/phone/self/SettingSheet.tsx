/**
 * Account settings in the phone design: a card becomes a row that opens it in a sheet. On the desktop it is just the card.
 * A closed sheet's card is not on the page; what it holds with useKept is kept here, above the two layouts.
 */
import { ChevronRight, type LucideIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { usePhoneFrame } from "../../../lib/phone-look";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog";
import "../../../phone-kit.css";
import { createKeptStore, KeptContext } from "./kept";
import "./self.css";

export function SettingSheet({ icon: Icon, title, text, startOpen = false, anchor, children }: Readonly<{ icon: LucideIcon; title: string; text: string; startOpen?: boolean; anchor?: string; children: ReactNode }>) {
  const phone = usePhoneFrame();
  const { hash, key } = useLocation();
  const asked = anchor !== undefined && hash === anchor;
  const [open, setOpen] = useState(startOpen || asked);
  const [kept] = useState(createKeptStore);
  // `key` too: the same link pressed again, on the same page, opens it again.
  useEffect(() => {
    if (asked) setOpen(true);
  }, [asked, key]);
  if (!phone) return <KeptContext.Provider value={kept}>{children}</KeptContext.Provider>;
  return (
    <KeptContext.Provider value={kept}>
      <div className="phone-list">
        <button type="button" className="phone-item focus-ring" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <span className="phone-tile" data-tone="main"><Icon aria-hidden="true" /></span>
          <span className="min-w-0 flex-1">
            <span className="phone-item-title">{title}</span>
            <span className="phone-item-text">{text}</span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4.5 shrink-0 text-muted-foreground" />
        </button>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="self-sheet">
          <DialogTitle className="sr-only">{title}</DialogTitle>
          <DialogDescription className="sr-only">{text}</DialogDescription>
          {children}
        </DialogContent>
      </Dialog>
    </KeptContext.Provider>
  );
}
