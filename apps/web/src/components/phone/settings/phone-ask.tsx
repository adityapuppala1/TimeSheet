/** On the phone a press that cannot be taken back is asked about first: the buttons are a finger apart. On the desktop it goes ahead as before. */
import { useEffect, useSyncExternalStore } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";

interface Question {
  title: string;
  text: string;
  yes: string;
  action: () => void;
}

let pending: Question | null = null;
const listeners = new Set<() => void>();
const put = (next: Question | null) => {
  pending = next;
  listeners.forEach((l) => l());
};
const listen = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

const inPhoneFrame = () => !!document.documentElement.dataset.look && window.matchMedia("(max-width: 1023.98px)").matches;

export function askOnPhone(title: string, action: () => void, options: { text?: string; yes?: string } = {}): void {
  if (inPhoneFrame()) askFirst(title, action, options);
  else action();
}

/** Asked on every screen. The page must draw a PhoneAskHost. */
export function askFirst(title: string, action: () => void, { text = "This can't be undone.", yes = "Remove" } = {}): void {
  put({ title, text, yes, action });
}

export function PhoneAskHost() {
  const question = useSyncExternalStore(listen, () => pending);
  // A question goes with the page, or the area, that asked it.
  useEffect(() => () => put(null), []);
  if (!question) return null;
  return (
    <AlertDialog open onOpenChange={(open) => !open && put(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{question.title}</AlertDialogTitle>
          <AlertDialogDescription>{question.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => {
              put(null);
              question.action();
            }}
          >
            {question.yes}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
