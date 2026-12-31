/**
 * WHAT: "Sign in with fingerprint or face" on the sign-in page, and the offer to switch it on after a sign-in with a password. Only inside the phone app, and the
 * button only on a phone that has a key. pages/Login.tsx and components/phone/signin/PhoneSignIn.tsx both use them.
 */
import { Fingerprint, ScanFace } from "lucide-react";
import { fingerOrFace } from "../../lib/device-key";
import { isApple } from "../../lib/phone-look";
import type { SignIn } from "../../lib/use-sign-in";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Button } from "../ui/button";

const Mark = isApple() ? ScanFace : Fingerprint;

export function PhoneKeyButton({ phone, className }: Readonly<{ phone: SignIn["phoneKey"]; className?: string }>) {
  const problem = phone.problem && <p role="alert" className="text-sm font-medium text-destructive-ink">{phone.problem}</p>;
  // The key can go with the try that failed. Why it did is still said.
  if (!phone.key) return problem;
  return (
    <div className="grid gap-2">
      {problem}
      <Button type="button" onClick={phone.signIn} disabled={phone.pending} aria-busy={phone.pending} className={className}>
        <Mark aria-hidden="true" />
        {phone.pending ? "Checking…" : `Sign in with ${fingerOrFace()}`}
      </Button>
      {phone.key.name && <p className="text-center text-sm text-muted-foreground">as {phone.key.name}</p>}
    </div>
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
          <AlertDialogDescription>Your password is not saved, and your fingerprint or face never leaves this phone. You can switch it off in your profile.</AlertDialogDescription>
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
