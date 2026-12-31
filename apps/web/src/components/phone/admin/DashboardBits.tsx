/** What the dashboards page needs on a phone: tiles put in order by buttons, and a question before something is removed. */
import { ChevronDown, ChevronUp } from "lucide-react";
import { useState, type ReactNode } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import "./admin.css";

function moved<T>(list: T[], from: number, by: number): T[] {
  const next = [...list];
  const [one] = next.splice(from, 1);
  next.splice(from + by, 0, one);
  return next;
}

export function MoveButtons<T>({ index, list, onMove }: Readonly<{ index: number; list: T[]; onMove: (next: T[]) => void }>) {
  return (
    <span className="flex gap-1">
      <Button variant="outline" className="h-11 w-11 p-0" aria-label={`Move tile ${index + 1} up`} disabled={index === 0} onClick={() => onMove(moved(list, index, -1))}>
        <ChevronUp className="h-4 w-4" aria-hidden="true" />
      </Button>
      <Button variant="outline" className="h-11 w-11 p-0" aria-label={`Move tile ${index + 1} down`} disabled={index === list.length - 1} onClick={() => onMove(moved(list, index, 1))}>
        <ChevronDown className="h-4 w-4" aria-hidden="true" />
      </Button>
    </span>
  );
}

/** On a phone a small bin is easy to hit by mistake, and what it removes does not come back: ask first. */
export function AskFirst({ phone, title, onYes, children }: Readonly<{ phone: boolean; title: string; onYes: () => void; children: (press: () => void) => ReactNode }>) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      {children(phone ? () => setAsking(true) : onYes)}
      {asking && (
        <AlertDialog open onOpenChange={setAsking}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{title}</AlertDialogTitle>
              <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
              <AlertDialogAction className="min-h-[44px]" onClick={onYes}>Remove</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
