/** One choice for the desk: decide, end the cover, keep the card. Fetched once per opening, since each fetch is on record, and not kept. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  HR_BENEFIT_END_LABELS,
  HR_BENEFIT_EVENT_LABELS,
  HR_BENEFIT_LEVEL_LABELS,
  HR_BENEFIT_NOMINEE_RELATION_LABELS,
  HR_BENEFIT_OCCASION_LABELS,
  HR_BENEFIT_REJECT_LABELS,
  HR_BENEFIT_RELATION_LABELS,
  hrBenefitRejectReasons,
  type HrBenefitDeskDetail,
  type HrBenefitPersonOnCover,
  type HrBenefitRejectReason
} from "@timesheet/shared";
import { choiceTitle, deskAmountRows, monthName } from "../../lib/hr-benefits";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { HrProblem } from "../hiring/HrConflict";
import { Facts, Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS, HrReadOnlyNote } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { FileField } from "../support/support-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";
import { BenefitFiles, BenefitStatusBadge } from "./BenefitParts";

export function ChoiceSheet({ id, onClose }: Readonly<{ id: string; onClose: () => void }>) {
  const q = useQuery({ queryKey: [...HR_BENEFITS_KEY, "choice", id], queryFn: () => hrBenefitsApi.choice(id), retry: false, gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={q.data?.person.name ?? "Choice"} description="This opening is recorded." className="sm:w-[min(40rem,100vw)]">
      <Load q={q} fallback="The choice could not be loaded.">{(c) => <Body c={c} reload={() => runInBackground(q.refetch())} />}</Load>
    </HrSheet>
  );
}

function Body({ c, reload }: Readonly<{ c: HrBenefitDeskDetail; reload: () => void }>) {
  const qc = useQueryClient();
  const own = c.own;
  const write = useHrWrite<HrBenefitDeskDetail>();
  /** Each write answers with the choice as it is now; the lists are asked again. */
  const run = (work: () => Promise<HrBenefitDeskDetail>, said: string, then?: () => void) =>
    write.run(work, (next) => {
      qc.setQueryData([...HR_BENEFITS_KEY, "choice", c.id], next);
      runInBackground(qc.invalidateQueries({ queryKey: [...HR_BENEFITS_KEY, "choices"] }));
      runInBackground(qc.invalidateQueries({ queryKey: [...HR_BENEFITS_KEY, "attention"] }));
      toast.success(said);
      then?.();
    });
  const cover = c.status === "APPROVED" && c.choice === "ENROL";
  return (
    <div className="grid min-w-0 gap-4">
      <div><BenefitStatusBadge status={c.status} /></div>
      <Facts
        rows={[
          [c.choice === "ENROL" ? "Plan" : "Choice", choiceTitle(c)],
          ...(c.level ? ([["Covers", HR_BENEFIT_LEVEL_LABELS[c.level]]] as const) : []),
          ["Occasion", c.event ? `${HR_BENEFIT_EVENT_LABELS[c.event.kind]}, ${longDay(c.event.happenedOn)}` : HR_BENEFIT_OCCASION_LABELS[c.occasion]],
          ["Sent on", longDay(c.sentAt)],
          [c.choice === "ENROL" ? "Cover from" : "From", longDay(c.startsOn)],
          ...(c.endsOn ? ([["Cover to", longDay(c.endsOn)]] as const) : []),
          ...(c.endReason ? ([["Why it ends", HR_BENEFIT_END_LABELS[c.endReason]]] as const) : []),
          ...(c.amounts ? deskAmountRows(c.amounts) : []),
          ...(c.rejectReason ? ([["Reason", HR_BENEFIT_REJECT_LABELS[c.rejectReason]]] as const) : [])
        ]}
      />
      {c.covered.length > 0 && <Section title="Covered with them" items={c.covered.map((m) => `${m.name}, ${HR_BENEFIT_RELATION_LABELS[m.relation].toLowerCase()}, born ${longDay(m.bornOn)}`)} />}
      {c.nominees.length > 0 && <Section title="Nominees" items={c.nominees.map(nomineeLine)} />}
      {c.windowCancelled && <HrReadOnlyNote>It was sent in a yearly window that HR cancelled since. Decide it like any other.</HrReadOnlyNote>}
      {c.covered.map((m) => m.waiting && <MemberChange key={`${m.id}:${m.version}`} c={c} member={m} own={own} pending={write.pending} run={run} />)}
      {c.lockedMonths.length > 0 && (
        <p className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">
          <span className="font-medium">Locked payroll months are not corrected: </span>
          {`${c.lockedMonths.map(monthName).join(", ")}. Settle the difference yourself.`}
        </p>
      )}
      {c.problem && <p role="alert" className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm"><span className="font-medium">It can't be approved now: </span>{c.problem}</p>}
      {own && <HrReadOnlyNote>This is your own choice. Somebody else who runs benefits has to handle it.</HrReadOnlyNote>}
      <HrProblem text={write.problem} onReload={write.conflict || write.code === "HR_BENEFIT_OVERTAKEN" ? () => { write.clear(); reload(); } : undefined} />
      {c.can.decide && <Decide c={c} pending={write.pending} run={run} />}
      {cover && !own && <Card key={c.version} c={c} pending={write.pending} run={run} />}
      {cover && own && c.card && <BenefitFiles files={[c.card]} label="Card" />}
      {cover && !own && <EndCover c={c} pending={write.pending} run={run} />}
      {c.can.undoEnd && <UndoEnd c={c} pending={write.pending} run={run} />}
    </div>
  );
}

function Section({ title, items }: Readonly<{ title: string; items: string[] }>) {
  return (
    <section aria-label={title} className="grid min-w-0 gap-1 border-t border-border pt-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      <ul className="grid min-w-0 gap-1">{items.map((item, i) => <li key={i} className="break-words text-sm">{item}</li>)}</ul>
    </section>
  );
}

interface Act {
  c: HrBenefitDeskDetail;
  pending: boolean;
  run: (work: () => Promise<HrBenefitDeskDetail>, said: string, then?: () => void) => void;
}
function Decide({ c, pending, run }: Readonly<Act>) {
  const [reason, setReason] = useState<HrBenefitRejectReason | "">("");
  const [asked, setAsked] = useState<"APPROVE" | "REJECT" | null>(null);
  const confirm = () => {
    const what = asked;
    setAsked(null);
    if (what === "APPROVE") return run(() => hrBenefitsApi.decide(c.id, { decision: "APPROVE", version: c.version }), "Approved.");
    if (reason) run(() => hrBenefitsApi.decide(c.id, { decision: "REJECT", version: c.version, reason }), "Refused.");
  };
  return (
    <section aria-label="Decide" className="grid min-w-0 gap-3 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Decide</h3>
      <Button className="min-h-[44px] justify-self-start" disabled={pending || c.problem !== null} onClick={() => setAsked("APPROVE")}>Approve</Button>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <HrField label="Reason for refusing">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={reason} onChange={(e) => setReason(e.target.value as HrBenefitRejectReason)}>
                <option value="" disabled>Choose a reason</option>
                {hrBenefitRejectReasons.map((r) => <option key={r} value={r}>{HR_BENEFIT_REJECT_LABELS[r]}</option>)}
              </select>
            )}
          </HrField>
        </div>
        <Button variant="outline" className="min-h-[44px]" disabled={pending || reason === ""} onClick={() => setAsked("REJECT")}>Refuse</Button>
      </div>
      {asked && <HrConfirmDialog open title={asked === "APPROVE" ? "Approve this choice?" : "Refuse this choice?"} body={asked === "APPROVE" ? approveText(c) : "They are told, and see the reason."} action={asked === "APPROVE" ? "Approve" : "Refuse"} onConfirm={confirm} onClose={() => setAsked(null)} />}
    </section>
  );
}

const nomineeLine = (n: HrBenefitDeskDetail["nominees"][number]): string => {
  const guardian = n.guardian ? `, guardian ${n.guardian}` : "";
  return `${n.name}, ${HR_BENEFIT_NOMINEE_RELATION_LABELS[n.relation].toLowerCase()}, born ${longDay(n.bornOn)}: ${n.share}%${guardian}`;
};
function approveText(c: HrBenefitDeskDetail): string {
  const text = "Cover of the same kind that they have now ends the day before this one starts. They are told.";
  if (c.lockedMonths.length === 0) return text;
  const months = c.lockedMonths.map(monthName).join(", ");
  return `${text} Locked payroll months are not corrected: ${months}.`;
}

function MemberChange({ c, member, own, pending, run }: Readonly<Act & { member: HrBenefitPersonOnCover; own: boolean }>) {
  const to = member.waiting!;
  const decide = (decision: "APPROVE" | "REJECT") => run(() => hrBenefitsApi.decideMember(c.id, member.id, member.version, decision), decision === "APPROVE" ? "New details approved." : "Old details kept.");
  return (
    <section aria-label={`New details of ${member.name}`} className="grid min-w-0 gap-2 rounded-lg border border-warning/50 bg-warning/10 p-3">
      <h3 className="text-sm font-semibold">New name and birth date to check</h3>
      <Facts rows={[["Now", `${member.name}, born ${longDay(member.bornOn)}`], ["Sent", `${to.name}, born ${longDay(to.bornOn)}`]]} />
      {!own && (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button className="min-h-[44px]" disabled={pending} onClick={() => decide("APPROVE")}>Approve the new details</Button>
          <Button variant="outline" className="min-h-[44px]" disabled={pending} onClick={() => decide("REJECT")}>Keep the old ones</Button>
        </div>
      )}
    </section>
  );
}

function UndoEnd({ c, pending, run }: Readonly<Act>) {
  const [asked, setAsked] = useState(false);
  return (
    <section aria-label="Undo the end" className="grid min-w-0 gap-2 border-t border-border pt-4">
      <p className="text-sm text-muted-foreground">The cover was ended because they left. If that was wrong, undo it.</p>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={pending} onClick={() => setAsked(true)}>Undo the end</Button>
      {asked && <HrConfirmDialog open title="Undo the end of this cover?" body="The cover goes on again." action="Undo the end" onConfirm={() => { setAsked(false); run(() => hrBenefitsApi.undoEnd(c.id, c.version), "The cover goes on."); }} onClose={() => setAsked(false)} />}
    </section>
  );
}

function Card({ c, pending, run }: Readonly<Act>) {
  const [number, setNumber] = useState(c.memberNumber ?? "");
  const [files, setFiles] = useState<File[]>([]);
  return (
    <section aria-label="Insurance card" className="grid min-w-0 gap-3 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Insurance card</h3>
      <HrField label="Member number" help="The number the insurer gave them.">{(p) => <Input {...p} autoComplete="off" maxLength={60} value={number} onChange={(e) => setNumber(e.target.value)} />}</HrField>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={pending || number.trim() === (c.memberNumber ?? "")} onClick={() => run(() => hrBenefitsApi.saveCardNumber(c.id, c.version, number.trim()), "Saved.")}>Save number</Button>
      {c.card && <BenefitFiles files={[c.card]} label="Card file. Opening it is recorded." />}
      <FileField files={files} onChange={setFiles} max={1} />
      {files[0] && <Button className="min-h-[44px] justify-self-start" disabled={pending} onClick={() => run(() => hrBenefitsApi.addCardFile(c.id, c.version, files[0]!), "Card added.", () => setFiles([]))}>{c.card ? "Replace the card" : "Add the card"}</Button>}
    </section>
  );
}

function EndCover({ c, pending, run }: Readonly<Act>) {
  // Only the form's first value: the server decides which days are allowed.
  const [endsOn, setEndsOn] = useState("");
  const [asked, setAsked] = useState(false);
  return (
    <section aria-label="End cover" className="grid min-w-0 gap-3 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">End this cover</h3>
      <HrField label="Last day of cover">{(p) => <Input {...p} type="date" min={c.today} value={endsOn} onChange={(e) => setEndsOn(e.target.value)} />}</HrField>
      <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={pending || endsOn === ""} onClick={() => setAsked(true)}>End cover</Button>
      {asked && <HrConfirmDialog open title="End this cover?" body={`Cover ends on ${longDay(endsOn)}. This can't be undone here.`} action="End cover" onConfirm={() => { setAsked(false); run(() => hrBenefitsApi.endCover(c.id, c.version, endsOn), "Saved."); }} onClose={() => setAsked(false)} />}
    </section>
  );
}
