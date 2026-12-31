/** The question before the page's main button closes a ticket. */
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";

export function ConfirmClose({ open, ticketKey, onClose, onConfirm }: Readonly<{ open: boolean; ticketKey: string; onClose: () => void; onConfirm: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader className="text-left">
          <DialogTitle>Close {ticketKey}?</DialogTitle>
          <DialogDescription>Not everybody can reopen a closed ticket.</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button variant="outline" className="h-12" onClick={onClose}>Cancel</Button>
          <Button
            className="h-12"
            onClick={() => {
              onClose();
              onConfirm();
            }}
          >
            Close ticket
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
