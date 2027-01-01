/**
 * WHAT: signing in with fingerprint or face on the sign-in page: a card for each account this phone can open, and the offer to switch it on after a sign-in with a
 * password. The phone can't tell whose finger it was, so the person chooses the account first and the phone's question names it. Only inside the phone app, and the
 * cards only on a phone that has a key. pages/Login.tsx and components/phone/signin/PhoneSignIn.tsx both use them.
 */
import { Fingerprint, LoaderCircle, ScanFace, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { fingerOrFace } from "../../lib/device-key";
import { initialsFor } from "../../lib/identity-colors";
import type { PhoneKeyEntry } from "../../lib/phone-key";
import { isApple } from "../../lib/phone-look";
import type { SignIn } from "../../lib/use-sign-in";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Avatar, AvatarFallback } from "../ui/avatar";
import { Button } from "../ui/button";

const Mark = isApple() ? ScanFace : Fingerprint;

type PhoneKeys = SignIn["phoneKey"];

function Account({ entry, last, phone }: Readonly<{ entry: PhoneKeyEntry; last: boolean; phone: PhoneKeys }>) {
  const asking = phone.pending === entry.keyId;
  const name = entry.name || "Your account";
  return (
    <button
      type="button"
      onClick={() => phone.signIn(entry)}
      disabled={phone.pending !== null}
      aria-busy={asking}
      aria-label={[`Sign in as ${name}`, entry.detail, `with ${fingerOrFace()}`].filter(Boolean).join(", ")}
      className="focus-ring flex min-h-[72px] w-full touch-manipulation items-center gap-3 rounded-2xl border border-border bg-card p-3 text-left text-card-foreground transition-transform active:scale-[0.98] disabled:opacity-60 aria-busy:border-primary aria-busy:opacity-100"
    >
      <Avatar className="size-11"><AvatarFallback className="text-base">{initialsFor(name)}</AvatarFallback></Avatar>
      <span className="min-w-0 flex-1">
        <span className="block break-words font-semibold leading-snug">{name}</span>
        {entry.detail && <span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">{entry.detail}</span>}
        {last && <span className="block text-xs font-semibold text-primary">Last used</span>}
      </span>
      <span aria-hidden="true" className="grid size-11 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
        {asking ? <LoaderCircle className="size-6 motion-safe:animate-spin" /> : <Mark className="size-6" />}
      </span>
    </button>
  );
}

function Removable({ entry, onRemove }: Readonly<{ entry: PhoneKeyEntry; onRemove: () => void }>) {
  return (
    <div className="flex min-h-[72px] items-center gap-3 rounded-2xl border border-border bg-card p-3">
      <span className="min-w-0 flex-1">
        <span className="block break-words font-semibold leading-snug">{entry.name || "Your account"}</span>
        {entry.detail && <span className="block text-sm text-muted-foreground [overflow-wrap:anywhere]">{entry.detail}</span>}
      </span>
      <Button type="button" variant="outline" className="h-11 text-destructive-ink" onClick={onRemove} aria-label={["Remove " + (entry.name || "your account"), entry.detail, "from this phone"].filter(Boolean).join(", ")}>
        <Trash2 aria-hidden="true" /> Remove
      </Button>
    </div>
  );
}

export function PhoneKeyAccounts({ phone }: Readonly<{ phone: PhoneKeys }>) {
  const [removing, setRemoving] = useState(false);
  const [leaving, setLeaving] = useState<PhoneKeyEntry | null>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const takeOff = () => {
    if (leaving) phone.forget(leaving);
    setLeaving(null);
  };
  const { keys } = phone;
  const problem = phone.problem && <p role="alert" className="text-sm font-medium text-destructive-ink">{phone.problem}</p>;
  // The key can go with the try that failed. Why it did is still said.
  if (keys.length === 0) return problem || null;
  const many = keys.length > 1;
  return (
    <section aria-labelledby="phone-accounts" className="grid gap-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="phone-accounts" className="text-base font-semibold">{many ? "Who is signing in?" : `Sign in with ${fingerOrFace()}`}</h2>
        <button ref={edit} type="button" className="focus-ring -my-2 min-h-11 shrink-0 rounded-lg px-2 text-sm font-semibold text-primary" disabled={phone.pending !== null} onClick={() => setRemoving(!removing)}>
          {removing ? "Done" : "Edit"}
        </button>
      </div>
      {problem}
      <ul className="grid gap-2">
        {keys.map((entry, index) => (
          <li key={entry.keyId}>{removing ? <Removable entry={entry} onRemove={() => setLeaving(entry)} /> : <Account entry={entry} last={many && index === 0} phone={phone} />}</li>
        ))}
      </ul>
      {many && !removing && <p className="text-sm text-muted-foreground">Choose an account, then use your {fingerOrFace()}. Every fingerprint or face saved on this phone opens all of these accounts.</p>}
      <AlertDialog open={leaving !== null} onOpenChange={(open) => !open && setLeaving(null)}>
        <AlertDialogContent className="rounded-2xl" onCloseAutoFocus={(event) => { event.preventDefault(); edit.current?.focus(); }}>
          <AlertDialogHeader>
            <AlertDialogTitle>Take {leaving?.name || "this account"} off this phone?</AlertDialogTitle>
            <AlertDialogDescription>The account itself stays. To use a {fingerOrFace()} here again, sign in with the password and switch it on in your profile. Your profile lists this phone until you remove it there.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button type="button" variant="outline" onClick={() => setLeaving(null)}>Keep it</Button>
            <Button type="button" variant="destructive" onClick={takeOff}>Take it off</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

export function PhoneKeyOffer({ offer }: Readonly<{ offer: SignIn["offer"] }>) {
  return (
    <AlertDialog open={offer.open}>
      <AlertDialogContent className="rounded-2xl">
        <AlertDialogHeader>
          <span className="mx-auto mb-2 grid size-12 place-items-center sm:mx-0 rounded-2xl bg-primary/10 text-primary">
            <Mark aria-hidden="true" className="size-6" />
          </span>
          <AlertDialogTitle>Sign in with {fingerOrFace()} next time?</AlertDialogTitle>
          <AlertDialogDescription>Your password is not saved, and your fingerprint or face never leaves this phone. Anyone whose fingerprint or face is saved on this phone could open your account. Your name and email show on its sign-in page. You can switch it off in your profile.</AlertDialogDescription>
        </AlertDialogHeader>
        {offer.problem && <p role="alert" className="text-sm font-medium text-destructive-ink">{offer.problem}</p>}
        <AlertDialogFooter>
          <Button type="button" variant="outline" onClick={offer.decline} disabled={offer.pending}>Not now</Button>
          <Button type="button" onClick={offer.accept} disabled={offer.pending} aria-busy={offer.pending}>{offer.pending ? "Waiting for your phone…" : "Switch it on"}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
