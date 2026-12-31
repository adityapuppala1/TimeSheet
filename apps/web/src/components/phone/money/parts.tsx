/** Small parts of the money pages in the phone design. On the desktop each draws what stood there before, and nothing more. */
import { Children, useState, type ReactNode } from "react";
import { usePhoneFrame } from "../../../lib/phone-look";
import { HrConfirmDialog } from "../../people/hr-org-ui";
import { PhoneFoot } from "../kit";
import { Fold } from "./PhoneRows";
import "./money.css";

/** A page's actions: in the phone design they stand at the foot, above the menu. */
export function ActsBar({ className, children }: Readonly<{ className: string; children: ReactNode }>) {
  const phone = usePhoneFrame();
  if (!phone) return <div className={className}>{children}</div>;
  if (Children.toArray(children).length === 0) return null;
  return (
    <PhoneFoot>
      <div className="mn-acts w-full">{children}</div>
    </PhoneFoot>
  );
}

/** Filters that would fill the screen before the first item: folded away in the phone design. `summary` says which are on. */
export function Filters({ summary = "Filters", startOpen, children }: Readonly<{ summary?: string; startOpen?: boolean; children: ReactNode }>) {
  const phone = usePhoneFrame();
  if (!phone) return <>{children}</>;
  return <Fold summary={summary} startOpen={startOpen}>{children}</Fold>;
}

/**
 * A dialog with a written reason. In the phone design it is easy to push away by mistake, so there it asks first once something was
 * typed. `close` is for the dialog's own closing, never for after saving.
 */
export function useTypedGuard(onClose: () => void) {
  const phone = usePhoneFrame();
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const leave = () => {
    setText("");
    setAsking(false);
    onClose();
  };
  const close = () => (phone && text.trim() !== "" ? setAsking(true) : leave());
  const dialog = <HrConfirmDialog open={asking} title="Close without saving?" body="What you changed here will be lost." action="Close without saving" onClose={() => setAsking(false)} onConfirm={leave} />;
  return { close, leave, typed: setText, dialog };
}
