import { useState } from "react";
import { useUnsavedGuard } from "../../hooks/use-unsaved-guard";
import { useAreaStays } from "../settings/settings-area";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";

/** Mounted only while something is unsaved, so it is not one more blocker on every settings tab. A move between the areas of the settings page does not ask: the draft stays. */
export function LeaveGuard({ what }: Readonly<{ what: string }>) {
  const [ref] = useState(() => ({ current: true }));
  const blocker = useUnsavedGuard(ref, true, useAreaStays());
  if (blocker.state !== "blocked") return null;
  return (
    <AlertDialog open onOpenChange={(open) => !open && blocker.reset()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
          <AlertDialogDescription>{`Your changes to ${what} have not been saved.`}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-[44px]">Stay</AlertDialogCancel>
          <AlertDialogAction className="min-h-[44px]" onClick={() => blocker.proceed()}>
            Leave
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
