/** WHAT: how to put the app on this device: a button where the browser can, and the steps where it is done by hand. */
import { Download, Share, SquarePlus } from "lucide-react";
import { runInBackground } from "../../lib/run-in-background";
import { install, useInstallState } from "../../lib/pwa/install";
import { Button } from "../ui/button";

function Step({ children }: Readonly<{ children: React.ReactNode }>) {
  return <li className="pl-1">{children}</li>;
}

export function InstallHelp() {
  const state = useInstallState();
  if (state === "INSTALLED") return <p className="text-sm text-muted-foreground">You are using the installed app.</p>;
  if (state === "READY") {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-0 flex-1 basis-52 text-sm text-muted-foreground">It opens from your home screen or desktop, in its own window.</p>
        <Button type="button" className="min-h-[44px]" onClick={() => runInBackground(install())}>
          <Download aria-hidden="true" /> Install
        </Button>
      </div>
    );
  }
  if (state === "IPHONE") {
    return (
      <div className="grid gap-2 text-sm">
        <p>On an iPhone or iPad, add it from Safari:</p>
        <ol className="grid list-decimal gap-1.5 pl-5">
          <Step>
            Tap <Share className="inline h-4 w-4 align-text-bottom" aria-hidden="true" /> Share.
          </Step>
          <Step>
            Choose <SquarePlus className="inline h-4 w-4 align-text-bottom" aria-hidden="true" /> Add to Home Screen, then Add.
          </Step>
          <Step>Open it from the home screen and sign in once.</Step>
        </ol>
      </div>
    );
  }
  return <p className="text-sm text-muted-foreground">Open your browser's menu and choose Install or Add to Home Screen. If neither is there, this browser can't install it; Chrome and Edge can.</p>;
}
