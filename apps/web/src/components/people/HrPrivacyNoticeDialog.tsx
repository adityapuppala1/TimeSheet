/**
 * Write and publish the HR privacy notice. The body is plain text (50 to 20,000 characters); the Preview shows it exactly as
 * employees see it (text with preserved line breaks, never HTML). Pre-filled with the current body, else the starter.
 * Publishing asks everyone to accept again, so the confirm line says so. The wording is the owner's responsibility.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_POLICY_TEXT_MAX, HR_PRIVACY_NOTICE_BODY_MAX, HR_PRIVACY_NOTICE_BODY_MIN } from "@timesheet/shared";
import { HR_NOTICE_COUNSEL_NOTE, HR_NOTICE_REASK_LINE, hiddenTextProblem, policyErrorMessage } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrPoliciesApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

export interface HrPrivacyNoticeDialogProps {
  open: boolean;
  /** The current published text, or null before the first publish. */
  current: string | null;
  starter: string;
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

export function HrPrivacyNoticeDialog({ open, current, starter, onClose, onCloseFocus }: Readonly<HrPrivacyNoticeDialogProps>) {
  const sendingRef = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sendingRef.current && onClose()}>
      <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-2xl" onCloseAutoFocus={onCloseFocus}>
        {open && <NoticeForm current={current} starter={starter} onClose={onClose} sendingRef={sendingRef} />}
      </DialogContent>
    </Dialog>
  );
}

function NoticeForm({ current, starter, onClose, sendingRef }: Readonly<{ current: string | null; starter: string; onClose: () => void; sendingRef: { current: boolean } }>) {
  const qc = useQueryClient();
  const base = useId();
  const [body, setBody] = useState(current ?? starter);
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const count = body.trim().length;
  const countOk = count >= HR_PRIVACY_NOTICE_BODY_MIN && count <= HR_PRIVACY_NOTICE_BODY_MAX;

  const submit = async () => {
    if (sendingRef.current || !countOk) return;
    const found = hiddenTextProblem(body, note) ?? (note.trim().length > HR_POLICY_TEXT_MAX ? `Enter a change note of at most ${HR_POLICY_TEXT_MAX} characters.` : null);
    if (found) {
      setProblem(found);
      return;
    }
    setProblem(null);
    sendingRef.current = true;
    setSending(true);
    try {
      await hrPoliciesApi.publishPrivacyNotice(body.trim(), note.trim() === "" ? null : note.trim());
      toast.success("Privacy notice published.");
      await qc.invalidateQueries({ queryKey: ["hr"] });
      sendingRef.current = false;
      onClose();
    } catch (err) {
      setProblem(policyErrorMessage(err, "Could not publish. Try again."));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{current === null ? "Write the privacy notice" : "Edit and publish the privacy notice"}</DialogTitle>
        <DialogDescription>{HR_NOTICE_COUNSEL_NOTE}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <Label htmlFor={`${base}-body`}>Notice text</Label>
          <Button type="button" variant="outline" className="min-h-[44px]" aria-pressed={preview} onClick={() => setPreview((p) => !p)}>
            Preview
          </Button>
        </div>
        {preview && (
          <div aria-label="Preview of the notice" className="max-h-[50dvh] min-w-0 overflow-y-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-muted/30 p-3 text-sm">
            {body.trim()}
          </div>
        )}
        <Textarea id={`${base}-body`} hidden={preview} rows={14} value={body} aria-describedby={`${base}-count`} onChange={(e) => setBody(e.target.value)} />
        <p id={`${base}-count`} className={`text-xs ${countOk ? "text-muted-foreground" : "text-destructive"}`}>
          {`${count.toLocaleString("en-GB")} of ${HR_PRIVACY_NOTICE_BODY_MIN} to ${HR_PRIVACY_NOTICE_BODY_MAX.toLocaleString("en-GB")} characters`}
        </p>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-note`}>Change note (optional)</Label>
          <Input id={`${base}-note`} value={note} maxLength={HR_POLICY_TEXT_MAX} aria-describedby={`${base}-note-help`} onChange={(e) => setNote(e.target.value)} />
          <p id={`${base}-note-help`} className="text-xs text-muted-foreground">
            Don&apos;t type personal details here.
          </p>
        </div>
        <p className="text-sm">{HR_NOTICE_REASK_LINE}</p>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Not yet
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending || !countOk}>
            {sending ? "Publishing..." : "Publish"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
