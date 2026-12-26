/** The day a course was done. For the person and for HR. */
import { useState } from "react";
import { localToday } from "../../lib/hr-training";
import { HrField } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";

export function FinishDialog({ title, onSave, onClose }: Readonly<{ title: string; onSave: (day: string) => void; onClose: () => void }>) {
  const [day, setDay] = useState(localToday);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Mark as done</DialogTitle>
          <DialogDescription className="break-words">{title}</DialogDescription>
        </DialogHeader>
        <HrField label="Done on" required>{(p) => <Input {...p} type="date" className="min-h-[44px]" max={localToday()} value={day} onChange={(e) => setDay(e.target.value)} />}</HrField>
        <DialogFooter>
          <Button variant="outline" className="min-h-[44px]" onClick={onClose}>Cancel</Button>
          <Button className="min-h-[44px]" disabled={day === ""} onClick={() => onSave(day)}>Mark as done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
