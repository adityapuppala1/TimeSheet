/** "I cannot join" only tells HR; it ends nothing by itself. */
import { useState } from "react";
import { hrPublicCannotJoinSchema } from "@timesheet/shared";
import { dayAndMonth } from "../../../lib/hr-joining";
import { joiningLinkApi } from "../../../services/joining-link-api";
import { HrField, HR_CARD_CLASS } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Label } from "../../ui/label";
import { Textarea } from "../../ui/textarea";
import { useHrWrite } from "../use-hr-write";
import type { PortalProps } from "./portal-props";

export function CannotJoin({ token, data, set }: Readonly<PortalProps>) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  const send = useHrWrite();
  if (data.cannotJoinAt) return <p role="status" className="rounded-xl border border-border bg-muted/30 p-3 text-sm">{`You told HR on ${dayAndMonth(data.cannotJoinAt)} that you cannot join. HR will be in touch.`}</p>;
  if (!open) return <Button variant="ghost" className="min-h-[44px] justify-self-center text-muted-foreground" onClick={() => setOpen(true)}>I cannot join</Button>;
  const submit = () => {
    const parsed = hrPublicCannotJoinSchema.safeParse({ note, confirm });
    if (!parsed.success) return send.setProblem(parsed.error.issues[0].message);
    send.run(async () => set(await joiningLinkApi.cannotJoin(token, parsed.data.note)));
  };
  return (
    <form
      noValidate
      aria-label="I cannot join"
      className={HR_CARD_CLASS}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h2 className="text-base font-semibold">Tell HR that you cannot join</h2>
      <p className="text-sm text-muted-foreground">HR reads this and contacts you. Nothing is cancelled by this alone.</p>
      <HrField label="Anything you want to add" help="Optional.">{(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
      <div className="flex min-h-[44px] items-center gap-3">
        <Checkbox id="cannot-join" checked={confirm} onCheckedChange={(v) => setConfirm(v === true)} />
        <Label htmlFor="cannot-join">I cannot join</Label>
      </div>
      {send.problem && <p role="alert" className="text-sm text-destructive">{send.problem}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="outline" className="min-h-[44px] text-destructive" disabled={send.pending}>{send.pending ? "Sending..." : "Tell HR"}</Button>
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </form>
  );
}
