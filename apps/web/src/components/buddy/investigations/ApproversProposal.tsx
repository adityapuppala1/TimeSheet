/**
 * WHAT: in the Buddy Chat settings, the approvers somebody proposed, with what another super admin needs to know before confirming: who
 * proposed, who is proposed, who made their accounts, and what was changed about signing in. The server says who may confirm.
 * A DECISION IS NEVER SENT AGAIN BY ITSELF: it carries the hash of what was on the screen. After a refusal the proposal is read again.
 */
import { Check, CircleAlert, Info, X } from "lucide-react";
import { useRef, useState } from "react";
import type { BuddyApproversProposal, BuddySettingsView } from "@timesheet/shared";
import { sayError, statusOf } from "../../../lib/buddy/errors";
import { namesText, OWN_SIGN_IN_ONLY, shortDay, whenText } from "../../../lib/buddy/investigations";
import { runInBackground } from "../../../lib/run-in-background";
import { buddyApi } from "../../../services/buddy-api";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../ui/alert-dialog";
import { Alert, AlertDescription } from "../../ui/alert";
import { Button } from "../../ui/button";
import { Section, Trouble } from "./parts";

type Decision = "CONFIRMED" | "REFUSED";
interface Asked {
  decision: Decision;
  /** As it was when the dialog opened: that hash, and no other, is sent. */
  proposal: BuddyApproversProposal;
}
type Props = Readonly<{ proposal: BuddyApproversProposal | null; take: (next: BuddySettingsView) => void; reload: () => Promise<BuddySettingsView | undefined> }>;

function useDecision({ take, reload }: Pick<Props, "take" | "reload">, done: () => void) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [said, setSaid] = useState("");
  /** It was refused and could not be read again: nothing can be decided on what is shown. */
  const [old, setOld] = useState(false);
  const sending = useRef(false);
  const readAgain = async () => {
    const latest = await reload();
    setOld(!latest);
  };
  const send = ({ decision, proposal }: Asked) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem("");
    setSaid("");
    const end = () => {
      sending.current = false;
      setBusy(false);
      done();
    };
    runInBackground(
      buddyApi.decideApprovers({ decision, hash: proposal.hash }).then(
        (next) => {
          take(next);
          setSaid(decision === "CONFIRMED" ? "Confirmed. They can decide three days from now." : "Refused. Nobody became an approver.");
          end();
        },
        async (error: unknown) => {
          setProblem(sayError(error, "The decision was not saved. Try again."));
          if ([403, 404, 409].includes(statusOf(error) ?? 0)) await readAgain();
          end();
        }
      )
    );
  };
  return { busy, problem, said, old, send, readAgain };
}

function Proposed({ person }: Readonly<{ person: BuddyApproversProposal["people"][number] }>) {
  return (
    <li className="min-w-0 border-b border-border py-2.5 last:border-0">
      <p className="font-semibold wrap-anywhere">
        {person.name}
        {!person.active && <span className="text-warning-ink"> (no longer active)</span>}
      </p>
      <p className="text-xs text-muted-foreground wrap-anywhere">{person.email}</p>
      <p className="text-xs wrap-anywhere">
        Account made {shortDay(person.accountMadeAt)}. Made by: <b>{person.accountMadeBy?.name ?? "Not known"}</b>
      </p>
      {person.cantDecide && (
        <p className="mt-1.5 flex items-start gap-1.5 font-medium" data-cant-decide>
          <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning-ink" aria-hidden="true" />
          <span className="min-w-0 wrap-anywhere">{person.cantDecide}</span>
        </p>
      )}
    </li>
  );
}

function Shown({ proposal }: Readonly<{ proposal: BuddyApproversProposal }>) {
  return (
    <>
      <p className="wrap-anywhere">
        Proposed by <b>{proposal.proposedBy.name}</b>, {whenText(proposal.proposedAt)}. They are not approvers until another super admin confirms it.
      </p>
      <div>
        <h3 className="font-semibold">Proposed as approvers</h3>
        <ul className="grid min-w-0" aria-label="Proposed as approvers">
          {proposal.people.map((p) => (
            <Proposed key={p.id} person={p} />
          ))}
        </ul>
      </div>
      <div>
        <h3 className="font-semibold">Sign-in changes of the last 90 days</h3>
        {proposal.signInChanges.length ? (
          <ul className="grid min-w-0 list-disc gap-1 pl-5 wrap-anywhere" aria-label="Sign-in changes of the last 90 days">
            {proposal.signInChanges.map((change, i) => (
              <li key={`${i}:${change}`}>{change}</li>
            ))}
          </ul>
        ) : (
          <p>Nobody changed how people sign in within the last 90 days.</p>
        )}
      </div>
    </>
  );
}

export function ApproversProposal({ proposal, take, reload }: Props) {
  const [asked, setAsked] = useState<Asked | null>(null);
  /** The dialog closes because something was decided. */
  const decided = useRef(false);
  const taken = (...next: Parameters<typeof take>) => {
    decided.current = true;
    take(...next);
  };
  const { busy, problem, said, old, send, readAgain } = useDecision({ take: taken, reload }, () => setAsked(null));
  const outcome = useRef<HTMLParagraphElement>(null);
  const confirming = asked?.decision === "CONFIRMED";
  const names = asked ? namesText(asked.proposal.people.map((p) => p.name)) : "";
  const become = asked?.proposal.people.length === 1 ? "an approver" : "approvers";
  return (
    <>
      {/* Always here, so that what happened is announced, also after the box is gone. */}
      <p ref={outcome} tabIndex={-1} role="status" className={said ? "focus-ring rounded-lg border border-border bg-card p-3 text-sm font-semibold" : "sr-only"}>
        {said}
      </p>
      {problem && <Trouble text={problem} again="Read it again" retry={old ? () => runInBackground(readAgain()) : undefined} />}
      {proposal && (
        <div data-proposal className="min-w-0">
          <Section title="Approvers waiting for confirmation">
            <Shown proposal={proposal} />
            {proposal.whyNot && (
              <Alert variant="info">
                <Info />
                <AlertDescription>{proposal.whyNot}</AlertDescription>
              </Alert>
            )}
            {proposal.mayConfirm && <p className="font-medium">{OWN_SIGN_IN_ONLY}</p>}
            <div className="flex flex-wrap gap-2">
              {proposal.mayConfirm && (
                <Button className="min-h-[44px]" disabled={busy || old} onClick={() => setAsked({ decision: "CONFIRMED", proposal })}>
                  <Check aria-hidden="true" /> Confirm
                </Button>
              )}
              <Button variant="outline" className="min-h-[44px] text-destructive-ink" disabled={busy || old} onClick={() => setAsked({ decision: "REFUSED", proposal })}>
                <X aria-hidden="true" /> Refuse
              </Button>
            </div>
          </Section>
        </div>
      )}
      <AlertDialog open={asked !== null} onOpenChange={(open) => !open && !busy && setAsked(null)}>
        <AlertDialogContent
          className="max-h-[90dvh] overflow-y-auto"
          onCloseAutoFocus={(e) => {
            // After a decision the buttons are gone.
            if (decided.current) {
              e.preventDefault();
              outcome.current?.focus();
            }
            decided.current = false;
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{confirming ? "Confirm these approvers?" : "Refuse this proposal?"}</AlertDialogTitle>
            <AlertDialogDescription className="wrap-anywhere">
              {confirming
                ? `${names} can then decide, from three days after now, who may read other people's chats. Confirm only if you know that they are real people, each with their own account. Your name stays on record.`
                : `${names} will not become ${become}.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(e) => {
                e.preventDefault();
                if (asked) send(asked);
              }}
            >
              {confirming ? "Confirm approvers" : "Refuse proposal"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
