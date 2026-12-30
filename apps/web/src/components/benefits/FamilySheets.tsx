/** A person's own family list. Names and birth dates stay in the form and the request: never in an address, storage or a log. */
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { HR_BENEFIT_PRIVACY_NOTE, HR_BENEFIT_RELATION_LABELS, hrBenefitMemberSchema, hrBenefitRelations, type HrBenefitMemberInput, type HrBenefitMemberView, type HrBenefitRelation, type HrMyBenefits } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_MY_BENEFITS_KEY, hrBenefitsApi } from "../../services/hr-benefits-api";
import { HrProblem } from "../hiring/HrConflict";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS, HrReadOnlyNote, HrSheetForm } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { toast } from "../ui/toaster";

export function MemberForm({ member, today, onClose }: Readonly<{ member: HrBenefitMemberView | null; today: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const [d, setD] = useState<HrBenefitMemberInput>(() => (member ? { name: member.name, relation: member.relation, bornOn: member.bornOn } : { name: "", relation: "PARTNER", bornOn: "" }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrMyBenefits>("Could not save. Try again.");
  const submit = () => {
    const parsed = hrBenefitMemberSchema.safeParse(d);
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(
      () => (member ? hrBenefitsApi.saveMember(member.id, member.version, parsed.data) : hrBenefitsApi.addMember(parsed.data)),
      (next) => {
        qc.setQueryData(HR_MY_BENEFITS_KEY, next);
        const waits = member && next.family.find((m) => m.id === member.id)?.waiting;
        toast.success(waits ? "Sent to HR. The old details count until HR agrees." : "Saved");
        onClose();
      }
    );
  };
  return (
    <HrSheetForm title={member ? "Edit family member" : "Add family member"} description={HR_BENEFIT_PRIVACY_NOTE} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Name" required error={errors.name}>{(p) => <Input {...p} autoComplete="off" maxLength={120} value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} />}</HrField>
      <HrField label="Relation" required error={errors.relation} help={member?.covered ? "It can't change while they are covered." : undefined}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} disabled={member?.covered} value={d.relation} onChange={(e) => setD({ ...d, relation: e.target.value as HrBenefitRelation })}>
            {hrBenefitRelations.map((r) => <option key={r} value={r}>{HR_BENEFIT_RELATION_LABELS[r]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Birth date" required error={errors.bornOn}>{(p) => <Input {...p} type="date" min="1880-01-01" max={today} value={d.bornOn} onChange={(e) => setD({ ...d, bornOn: e.target.value })} />}</HrField>
    </HrSheetForm>
  );
}

export function FamilySheet({ family, today, onClose }: Readonly<{ family: HrBenefitMemberView[]; today: string; onClose: () => void }>) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<HrBenefitMemberView | "new" | null>(null);
  const [removing, setRemoving] = useState<HrBenefitMemberView | null>(null);
  const write = useHrWrite<HrMyBenefits>("Could not remove. Try again.");
  const remove = (m: HrBenefitMemberView) => {
    setRemoving(null);
    write.run(() => hrBenefitsApi.removeMember(m.id, m.version), (next) => {
      qc.setQueryData(HR_MY_BENEFITS_KEY, next);
      toast.success("Removed");
    });
  };
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title="My family">
      <div className="grid min-w-0 gap-3">
        <HrReadOnlyNote>{HR_BENEFIT_PRIVACY_NOTE}</HrReadOnlyNote>
        {family.length === 0 && <p className="text-sm text-muted-foreground">Nobody is listed. Add the people a plan should cover.</p>}
        <ul className="grid min-w-0 divide-y divide-border">
          {family.map((m) => (
            <li key={m.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{m.name}</p>
                <p className="text-xs text-muted-foreground">{`${HR_BENEFIT_RELATION_LABELS[m.relation]}, born ${longDay(m.bornOn)}`}</p>
                {m.waiting && <p className="break-words text-xs">{`Waiting for HR: ${m.waiting.name}, born ${longDay(m.waiting.bornOn)}. The details above count until then.`}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {m.covered && <Badge variant="info">On a plan</Badge>}
                <Button variant="ghost" className="min-h-[44px]" aria-label={`Edit ${m.name}`} onClick={() => setEditing(m)}>Edit</Button>
                {!m.covered && <Button variant="ghost" className="min-h-[44px]" aria-label={`Remove ${m.name}`} disabled={write.pending} onClick={() => setRemoving(m)}>Remove</Button>}
              </div>
            </li>
          ))}
        </ul>
        {family.some((m) => m.covered) && <p className="text-xs text-muted-foreground">To remove somebody who is on a plan, choose a plan without them first.</p>}
        <HrProblem text={write.problem} onReload={write.conflict ? () => runInBackground(qc.invalidateQueries({ queryKey: HR_MY_BENEFITS_KEY })) : undefined} />
        <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setEditing("new")}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add family member</Button>
      </div>
      {editing !== null && <MemberForm member={editing === "new" ? null : editing} today={today} onClose={() => setEditing(null)} />}
      {removing && <HrConfirmDialog open title={`Remove ${removing.name}?`} body="They leave your family list." action="Remove" onConfirm={() => remove(removing)} onClose={() => setRemoving(null)} />}
    </HrSheet>
  );
}
