/**
 * One change request in the phone design: what it is, who has approved, the plan as steps, tests, what it waits for and collides with.
 * All twelve sections of the form are one tap away in a sheet; Decline and Approve stand on the bottom menu.
 */
import { useQuery } from "@tanstack/react-query";
import { permissions, type ChangeState } from "@timesheet/shared";
import { Check, FileText, MessageSquare, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { CHANGE_TAB_GROUPS, changeActionLabel, humanizeChange } from "../../../lib/change-visuals";
import { changeApi, userApi, type ChangeDetail } from "../../../services/api";
import { useAuthStore } from "../../../store/auth";
import { ChangeSlaLadder } from "../../change/ChangeRunbook";
import { useChangeDecision } from "../../change/use-change-decision";
import { Button } from "../../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../../ui/sheet";
import { Textarea } from "../../ui/textarea";
import { PhoneFoot, PhoneHead, PhoneItem, PhoneList, PhoneSection, Pill, Steps } from "../kit";
import { approvalCount, approvalTone, plainText, riskTone, STEP_STATE, stateTone, testTone, windowText } from "./model";
import "./change.css";

interface Props {
  change: ChangeDetail;
  notices: ReactNode;
  /** The form's sections, opened at one of them. */
  sections: (initial: string) => ReactNode;
  moves: ChangeState[];
  moving: boolean;
  onMove: (to: ChangeState) => void;
  /** One for the page, so a half written comment survives turning the phone. */
  decision: ReturnType<typeof useChangeDecision>;
  /** A long text is typed and not saved. */
  unsaved: boolean;
  onDiscard: () => void;
}

function Approvals({ change }: Readonly<{ change: ChangeDetail }>) {
  if (change.approvals.length === 0) return null;
  const rows = [...change.approvals].sort((a, b) => b.round - a.round);
  const many = rows[0]!.round !== rows.at(-1)!.round;
  return (
    <PhoneSection title="Approvals">
      <PhoneList>
        {rows.map((a) => (
          <PhoneItem
            key={a.id}
            title={a.approver?.name ?? "Unknown"}
            text={[a.reason === "MANAGER_OF_REQUESTER" ? "Manager" : "Super admin", many ? `round ${a.round}` : "", a.comments ? `“${a.comments}”` : ""].filter(Boolean).join(" · ")}
            end={<Pill tone={approvalTone(a.status)}>{humanizeChange(a.status)}</Pill>}
          />
        ))}
      </PhoneList>
    </PhoneSection>
  );
}

function Plan({ change }: Readonly<{ change: ChangeDetail }>) {
  const users = useQuery({ queryKey: ["users", "pickable"], queryFn: () => userApi.list(), enabled: change.implementationSteps.some((s) => s.ownerId) });
  const nameOf = (id: string | null) => ((users.data ?? []) as { id: string; name: string }[]).find((u) => u.id === id)?.name;
  const steps = change.implementationSteps;
  const written = plainText(change.implementationPlan);
  return (
    <PhoneSection title="Plan">
      <div className="phone-card">
        {steps.length > 0 && (
          <Steps
            of={steps.map((s) => ({
              state: STEP_STATE[s.status],
              title: s.description,
              text: [s.plannedStart ? windowText(s.plannedStart, s.plannedEnd) : "", nameOf(s.ownerId), humanizeChange(s.status)].filter(Boolean).join(" · ")
            }))}
          />
        )}
        {steps.length === 0 && <p className="change-words">{written || "No plan written yet."}</p>}
      </div>
    </PhoneSection>
  );
}

function TestsAndWaits({ change }: Readonly<{ change: ChangeDetail }>) {
  const conflicts = useQuery({
    queryKey: ["change", change.id, "conflicts", change.plannedStart, change.plannedEnd],
    queryFn: () => changeApi.conflicts(change.id),
    enabled: Boolean(change.plannedStart && change.plannedEnd)
  });
  const found = conflicts.data?.conflicts ?? [];
  return (
    <>
      {change.testCases.length > 0 && (
        <PhoneSection title="Tests">
          <PhoneList>
            {change.testCases.map((t) => (
              <PhoneItem key={t.id} title={t.description} text={t.reference} end={<Pill tone={testTone(t.status)}>{humanizeChange(t.status)}</Pill>} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
      {change.dependencies.length > 0 && (
        <PhoneSection title="Dependencies">
          <PhoneList>
            {change.dependencies.map((d) => (
              <PhoneItem key={d.id} title={d.description} text={humanizeChange(d.dependencyType)} end={<Pill tone={d.status === "OPEN" ? "warn" : "good"}>{humanizeChange(d.status)}</Pill>} />
            ))}
          </PhoneList>
        </PhoneSection>
      )}
      {found.length > 0 && (
        <PhoneSection title="Scheduling conflicts">
          <PhoneList>
            {found.map((c, i) => <PhoneItem key={`${c.kind}-${i}`} title={c.message} />)}
          </PhoneList>
        </PhoneSection>
      )}
    </>
  );
}

function Facts({ change }: Readonly<{ change: ChangeDetail }>) {
  const facts: [string, string][] = [
    ["Window", windowText(change.plannedStart, change.plannedEnd)],
    ["Environment", humanizeChange(change.environment)],
    ["Implementer", change.ticket.assignee?.name ?? "Unassigned"],
    ["Category", change.category?.name ?? "None"],
    ["Project", change.ticket.project.name],
    ["Raised by", change.ticket.reporter.name],
    ...(change.outcome ? [["Outcome", humanizeChange(change.outcome)] as [string, string]] : [])
  ];
  return (
    <dl className="phone-card change-facts">
      {facts.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Moves({ moves, change, moving, onMove }: Readonly<Pick<Props, "moves" | "change" | "moving" | "onMove">>) {
  const may = useAuthStore((s) => s.user?.permissions.includes(permissions.CHANGES_WRITE));
  if (moves.length === 0) return null;
  return (
    <PhoneSection title="Move this change">
      <div className="change-moves">
        {moves.map((to) => (
          <Button key={to} variant={to === "CANCELLED" || to === "DRAFT" ? "outline" : "default"} disabled={moving || !may} onClick={() => onMove(to)}>
            {changeActionLabel(change.state, to)}
          </Button>
        ))}
      </div>
      {change.state === "AWAITING_APPROVAL" && <p className="change-words mt-2">Approved and rejected are written only by a recorded decision. Withdrawing it records this round as withdrawn and unlocks the plan.</p>}
    </PhoneSection>
  );
}

function Decision({ change, decision }: Readonly<Pick<Props, "change" | "decision">>) {
  const [asked, setAsked] = useState<"approve" | "decline" | null>(null);
  const { comments, setComments, decide } = decision;
  const approving = asked === "approve";
  return (
    <>
      <PhoneFoot>
        <Button variant="outline" onClick={() => setAsked("decline")}>
          <X aria-hidden="true" className="size-5" /> Decline
        </Button>
        <Button onClick={() => setAsked("approve")}>
          <Check aria-hidden="true" className="size-5" /> Approve
        </Button>
      </PhoneFoot>
      <Sheet open={asked !== null} onOpenChange={(open) => !open && setAsked(null)}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{approving ? "Approve" : "Decline"} {change.changeKey}</SheetTitle>
            <SheetDescription>{change.ticket.title}</SheetDescription>
          </SheetHeader>
          <div className="mt-3 grid gap-3">
            <Textarea rows={3} aria-label="Comments" value={comments} onChange={(e) => setComments(e.target.value)} placeholder="Comments, carried into the decision email." />
            <Button className="h-[50px]" variant={approving ? "success" : "destructive"} disabled={decide.isPending} onClick={() => decide.mutate(approving, { onSuccess: () => setAsked(null) })}>
              {approving ? "Approve this change" : "Decline this change"}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** The sheet with the form's sections. Plain fields save when left; a long text keeps a draft until its Save button. */
function SectionSheet({ change, sections, unsaved, onDiscard, section, onClose }: Readonly<Pick<Props, "change" | "sections" | "unsaved" | "onDiscard"> & { section: string | null; onClose: () => void }>) {
  const [asking, setAsking] = useState(false);
  const close = () => {
    // Escape and the grabber leave the focus in the field, which would go without saving.
    (document.activeElement as HTMLElement | null)?.blur();
    if (unsaved) setAsking(true);
    else onClose();
  };
  const discard = () => {
    setAsking(false);
    onDiscard();
    onClose();
  };
  return (
    <Sheet open={section !== null} onOpenChange={(open) => !open && close()}>
      <SheetContent className="change-sheet overflow-y-auto">
        <SheetHeader>
          <SheetTitle>{change.changeKey}</SheetTitle>
          <SheetDescription>A field is saved when you leave it. Long texts have their own Save button.</SheetDescription>
        </SheetHeader>
        {section && <div className="mt-2 min-w-0">{sections(section)}</div>}
        <Dialog open={asking} onOpenChange={setAsking}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Discard unsaved text?</DialogTitle>
              <DialogDescription>A long text is not saved yet. Use its Save button to keep it.</DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2">
              <Button variant="outline" className="min-h-[44px]" onClick={() => setAsking(false)}>Keep editing</Button>
              <Button variant="destructive" className="min-h-[44px]" onClick={discard}>Discard</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SheetContent>
    </Sheet>
  );
}

export function PhoneChange(props: Readonly<Props>) {
  const { change, sections } = props;
  const [section, setSection] = useState<string | null>(null);
  const approvals = approvalCount(change.approvals);
  const why = plainText(change.justification);
  const tabs = CHANGE_TAB_GROUPS.flatMap((g) => g.tabs.map((t) => ({ ...t, group: g.label })));
  return (
    <div className="change-phone">
      <PhoneHead title={change.ticket.title} text={`${change.changeKey} · ${humanizeChange(change.changeKind)} change`} />
      <div className="change-pills">
        <Pill tone={riskTone(change.riskLevel)}>{humanizeChange(change.riskLevel)} risk · {change.riskScore}/100</Pill>
        <Pill tone={stateTone(change.state)}>{humanizeChange(change.state)}</Pill>
        {approvals && <Pill tone="info">{approvals}</Pill>}
      </div>
      {why && <p className="change-words mt-3">{why}</p>}
      <div className="change-notices">{props.notices}</div>
      <Approvals change={change} />
      <Plan change={change} />
      <TestsAndWaits change={change} />
      <PhoneSection title="Details">
        <Facts change={change} />
      </PhoneSection>
      {change.sla && (
        <PhoneSection title="Against the clock">
          <div className="phone-card"><ChangeSlaLadder sla={change.sla} /></div>
        </PhoneSection>
      )}
      <PhoneSection title="The whole request">
        <PhoneList>
          <PhoneItem icon={MessageSquare} title="Comments and files" to={`/app/tickets?open=${change.ticketId}`} />
          {tabs.map((t) => <PhoneItem key={t.value} icon={FileText} title={t.label} text={t.group} onClick={() => setSection(t.value)} />)}
        </PhoneList>
      </PhoneSection>
      <Moves moves={props.moves} change={change} moving={props.moving} onMove={props.onMove} />
      {change.canDecide && <Decision change={change} decision={props.decision} />}
      <SectionSheet change={change} sections={sections} unsaved={props.unsaved} onDiscard={props.onDiscard} section={section} onClose={() => setSection(null)} />
    </div>
  );
}

