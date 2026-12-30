/** WHAT: what a person chooses about Buddy Chat's notices and about what others see of them, saved one choice at a time (GET and PUT /buddy/choices). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import type { BuddyChoicesInput, BuddyChoicesView, BuddyOutsideHours } from "@timesheet/shared";
import { readsChanged } from "../../lib/buddy/engine";
import { runInBackground } from "../../lib/run-in-background";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { Switch } from "../ui/switch";
import { SELECT, useWork } from "./details/use-work";

export const CHOICES_KEY = ["buddy", "choices"] as const;

// While a change is saved it is not disabled, which would drop the focus to the page. A second press does nothing.
function Row({ label, hint, checked, busy, disabled, onChange }: Readonly<{ label: string; hint?: string; checked: boolean; busy: boolean; disabled?: boolean; onChange: (on: boolean) => void }>) {
  return (
    <label className="flex min-h-[52px] cursor-pointer items-center gap-3 py-1">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold">{label}</span>
        {hint && <span className="block text-sm text-muted-foreground">{hint}</span>}
      </span>
      <Switch checked={checked} disabled={disabled} aria-disabled={busy} onCheckedChange={(on) => !busy && onChange(on)} aria-label={label} />
    </label>
  );
}

function Choices({ view }: Readonly<{ view: BuddyChoicesView }>) {
  const queryClient = useQueryClient();
  const { busy, run } = useWork();
  const save = (body: BuddyChoicesInput) => run(async () => queryClient.setQueryData(CHOICES_KEY, await buddyChatApi.saveChoices(body)));
  const hideReads = (on: boolean) =>
    run(async () => {
      queryClient.setQueryData(CHOICES_KEY, await buddyChatApi.saveChoices({ hideReads: on }));
      readsChanged();
    });
  const { choices, workspace } = view;
  const usual = workspace.outsideHours === "HOLD" ? "no notices until work starts" : "send as usual";
  return (
    <div className="grid min-w-0 divide-y divide-border">
      <Row label="Short notices" hint="For direct messages and mentions, while another page is open." checked={choices.notices} busy={busy} onChange={(notices) => save({ notices })} />
      <Row
        label="Show the message in a notice"
        hint={workspace.showText ? "Its beginning, not only who wrote." : "Your workspace does not allow this."}
        checked={workspace.showText && choices.showText}
        busy={busy}
        disabled={!workspace.showText}
        onChange={(showText) => save({ showText })}
      />
      <label className="grid min-w-0 gap-1 py-2 text-sm font-semibold">
        Outside my working hours
        <select className={`${SELECT} font-normal`} value={choices.outsideHours} aria-disabled={busy} onChange={(e) => !busy && save({ outsideHours: e.target.value as BuddyOutsideHours })}>
          <option value="WORKSPACE">As the workspace has it ({usual})</option>
          <option value="HOLD">No notices until work starts</option>
          <option value="SEND">Always send notices</option>
        </select>
      </label>
      {workspace.emailMentions && <Row label="Email about missed mentions" hint="When a mention stays unread for an hour. Without the message text." checked={choices.emailMentions} busy={busy} onChange={(emailMentions) => save({ emailMentions })} />}
      {(workspace.readReceipts || workspace.onlineStatus) && (
        <section aria-label="What others see of you" className="divide-y divide-border">
          <h3 className="pb-1 pt-4 text-sm font-bold">What others see of you</h3>
          {workspace.readReceipts && <Row label="Hide what I have read" hint="Then you don't see what others have read either." checked={choices.hideReads} busy={busy} onChange={hideReads} />}
          {workspace.onlineStatus && <Row label="Hide my status" hint="Online, away, on leave, shift ended, and that you are typing." checked={choices.hideStatus} busy={busy} onChange={(hideStatus) => save({ hideStatus })} />}
        </section>
      )}
    </div>
  );
}

function Body() {
  const query = useQuery({ queryKey: CHOICES_KEY, queryFn: buddyChatApi.choices, retry: false });
  if (query.data) return <Choices view={query.data} />;
  if (!query.isError) return <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <div role="alert" className="grid justify-items-start gap-2 text-sm">
      <p>Your choices could not be loaded.</p>
      <Button variant="outline" onClick={() => runInBackground(query.refetch())}>Try again</Button>
    </div>
  );
}

export function NotificationChoices({ open, onClose }: Readonly<{ open: boolean; onClose: () => void }>) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent data-buddy-layer className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Notifications and privacy</DialogTitle>
          <DialogDescription>Your own choices for Buddy Chat. The unread number counts either way.</DialogDescription>
        </DialogHeader>
        <Body />
        <p className="border-t border-border pt-3 text-sm text-muted-foreground">
          On your phone, also when the app is closed: <Link to="/app/profile?tab=account#devices" onClick={onClose} className="focus-ring rounded font-medium text-primary underline underline-offset-4">App and notifications</Link>
        </p>
      </DialogContent>
    </Dialog>
  );
}
