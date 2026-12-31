/** "Send N entries": the drafts of the shown week, asked once, with one message at the end. */
import { useQueryClient } from "@tanstack/react-query";
import { Send } from "lucide-react";
import { useState } from "react";
import { entriesWord, sendEach } from "../../../lib/send-week";
import { runInBackground } from "../../../lib/run-in-background";
import { buzz } from "../../../lib/phone-motion";
import { useFaceStatus } from "../../../lib/use-face-status";
import { timesheetApi } from "../../../services/api";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { toast } from "../../ui/toaster";

export function SendWeek({ drafts, name, busy, setBusy }: Readonly<{ drafts: ReadonlyArray<{ id: string }>; name: (id: string) => string; /** While they go, no single one can be sent as well. */ busy: boolean; setBusy: (busy: boolean) => void }>) {
  const queryClient = useQueryClient();
  const face = useFaceStatus();
  const [asking, setAsking] = useState(false);
  // A face check is good for one entry only: with it on, each entry keeps its own "Submit".
  if (drafts.length < 2 || face.data?.requiredForTimesheet) return null;
  const count = entriesWord(drafts.length);

  const send = async () => {
    setBusy(true);
    const { sent, failed } = await sendEach(drafts, (d) => timesheetApi.submitDraft(d.id), (d) => name(d.id));
    setBusy(false);
    if (failed.length === 0) {
      toast.success(`${entriesWord(sent)} sent for approval`, { id: "timesheet-sent" });
      buzz("done");
    } else {
      toast.error(`${sent} sent, ${failed.length} not sent`, { id: "timesheet-sent", description: failed.join(". "), duration: 12_000 });
    }
    runInBackground(queryClient.invalidateQueries({ queryKey: ["timesheets"] }));
    runInBackground(queryClient.invalidateQueries({ queryKey: ["dashboard"] }));
  };

  return (
    <>
      <Button className="mt-3 min-h-[44px] w-full" disabled={busy} onClick={() => setAsking(true)}>
        <Send aria-hidden="true" />
        {busy ? "Sending…" : `Send ${count}`}
      </Button>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send {count} for approval?</AlertDialogTitle>
            <AlertDialogDescription>These are the drafts of this week. Each one is approved or returned on its own.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Not yet</AlertDialogCancel>
            <AlertDialogAction onClick={() => runInBackground(send())}>Send {count}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
