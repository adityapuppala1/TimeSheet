/** Teammates and flows on the phone: a row for each, and its whole card in a sheet. */
import type { ReactNode } from "react";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/dialog";
import { Note, PhoneItem, PhoneList, Pill, type Tone } from "../kit";
import "./settings.css";

export interface EntityRow {
  id: string;
  mark: string;
  title: string;
  text: string;
  state: string;
  tone: Tone;
}

export function PhoneEntities({ label, rows, openId, onOpen, card }: Readonly<{ label: string; rows: EntityRow[]; openId: string | null; onOpen: (id: string | null) => void; card: (id: string) => ReactNode }>) {
  const open = rows.find((r) => r.id === openId);
  return (
    <>
      <PhoneList label={label}>
        {rows.map((r) => (
          <PhoneItem key={r.id} mark={<span className="phone-tile" data-tone="main" aria-hidden="true">{r.mark}</span>} title={r.title} text={r.text} end={<Pill tone={r.tone}>{r.state}</Pill>} onClick={() => onOpen(r.id)} />
        ))}
      </PhoneList>
      <Dialog open={!!open} onOpenChange={(value) => !value && onOpen(null)}>
        {open && (
          <DialogContent className="phone-entity-sheet overflow-x-hidden">
            <DialogTitle className="sr-only">{open.title}</DialogTitle>
            <DialogDescription className="sr-only">{open.text}</DialogDescription>
            <div className="min-w-0 pt-6">{card(open.id)}</div>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

/** What could not be read is said, never shown as nothing. */
export function PhoneFailed({ what, onRetry }: Readonly<{ what: string; onRetry: () => void }>) {
  return (
    <Note tone="bad" action={<Button size="sm" variant="outline" onClick={onRetry}>Retry</Button>}>
      <span role="alert">{what} could not be loaded.</span>
    </Note>
  );
}
