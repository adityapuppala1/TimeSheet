/** Under a secret that is shown once. The phone keeps every opened area, so without this it would stand there for the whole visit. */
import { Check } from "lucide-react";
import { usePhoneFrame } from "../../../lib/phone-look";
import { Button } from "../../ui/button";

export function SecretCopied({ onDone }: Readonly<{ onDone: () => void }>) {
  if (!usePhoneFrame()) return null;
  return (
    <Button type="button" variant="outline" className="mt-2 min-h-[44px] justify-self-start" onClick={onDone}>
      <Check className="h-4 w-4" aria-hidden="true" />I have copied it
    </Button>
  );
}
