/** WHAT: the question that stands above the text box while the other person's security number is not the one this device wrote down (priv-04). */
import { ShieldCheck, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { goOn, retry, whyOf, type Contact } from "../../../lib/buddy/private";
import { runInBackground } from "../../../lib/run-in-background";
import { Button } from "../../ui/button";

export function ChangedWarning({ chatId, userId, name, contact, onCompare }: Readonly<{ chatId: number; userId: string; name: string; contact: Contact; onCompare: () => void }>) {
  const [busy, setBusy] = useState(false);
  const [wrong, setWrong] = useState("");
  const [mustCompare, setMustCompare] = useState(false);
  const differs = contact.state === "DIFFERS";
  // Whoever compared before compares again.
  const mayGoOn = !differs && !contact.pin?.comparedAt && !mustCompare;

  const goOnWithout = async () => {
    setBusy(true);
    setWrong("");
    try {
      // The key that was on the screen: a later one is asked about again.
      const to = { chatId, userId };
      await goOn(to, contact.key);
      // What was stopped goes now, because the person has just said so.
      retry(to);
    } catch (error) {
      if (whyOf(error) === "MUST_COMPARE") setMustCompare(true);
      else setWrong("That didn't work. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Check before you write" className="max-h-[50%] shrink-0 overflow-y-auto border-t-4 border-warning bg-card p-3 text-sm" data-changed>
      <h3 className="flex items-center gap-2 font-bold">
        <TriangleAlert className="h-4 w-4 shrink-0 text-warning" aria-hidden="true" /> Check before you write
      </h3>
      <p className="mt-1 wrap-anywhere">
        {differs
          ? "The numbers didn't match. Nothing is sent or received in this chat on this device until you compare again and they match."
          : `${name}'s security number changed. They may have set up Private chat again, or somebody else may be using their account. Ask them before you go on.`}
      </p>
      {mustCompare && <p role="status" className="mt-1">You compared numbers with {name} before, so compare them again.</p>}
      {wrong && <p role="alert" className="mt-1 text-destructive-ink">{wrong}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button className="min-h-[44px] max-sm:w-full" onClick={onCompare}>
          <ShieldCheck aria-hidden="true" /> Compare
        </Button>
        {mayGoOn && (
          <Button variant="outline" className="min-h-[44px] max-sm:w-full" disabled={busy} onClick={() => runInBackground(goOnWithout())}>
            Go on without comparing
          </Button>
        )}
      </div>
    </section>
  );
}
