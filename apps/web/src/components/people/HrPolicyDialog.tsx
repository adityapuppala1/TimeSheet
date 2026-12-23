/**
 * Create (a three-step wizard, HrPolicyNewWizard) or edit a company policy: title, description and who it applies to. A title, description or scope edit makes no
 * new version. Sites come from the policy scope-options route (HR people cannot list sites through attendance), and the
 * ScopePicker runs no sites query of its own. Server refusals map to fixed messages. State resets on close (keyed form).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type MutableRefObject } from "react";
import { hrPolicyInputSchema, type HrPolicyAdminView } from "@timesheet/shared";
import { hiddenTextProblem, policyErrorMessage } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrPoliciesApi } from "../../services/hr-api";
import { ScopePicker, type ScopeValue } from "../attendance/ScopePicker";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { FORM_DIALOG_CLASS, FORM_FIELD_FULL, FormSection, RequiredMark } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { HrPolicyNewWizard } from "./HrPolicyNewWizard";
import { toast } from "../ui/toaster";

export interface HrPolicyDialogProps {
  open: boolean;
  /** null = create. */
  policy: HrPolicyAdminView | null;
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

export function HrPolicyDialog({ open, policy, onClose, onCloseFocus }: Readonly<HrPolicyDialogProps>) {
  const sendingRef = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sendingRef.current && onClose()}>
      <DialogContent className={FORM_DIALOG_CLASS} onCloseAutoFocus={onCloseFocus}>
        {open && policy === null && <HrPolicyNewWizard key="new" onClose={onClose} sendingRef={sendingRef} />}
        {open && policy !== null && <PolicyForm key={policy.id} policy={policy} onClose={onClose} sendingRef={sendingRef} />}
      </DialogContent>
    </Dialog>
  );
}

function PolicyForm({ policy, onClose, sendingRef }: Readonly<{ policy: HrPolicyAdminView | null; onClose: () => void; sendingRef: MutableRefObject<boolean> }>) {
  const qc = useQueryClient();
  const base = useId();
  const [title, setTitle] = useState(policy?.title ?? "");
  const [description, setDescription] = useState(policy?.description ?? "");
  const [scope, setScope] = useState<ScopeValue>({ scopeEmploymentTypes: policy?.scope.employmentTypes ?? [], scopeSiteIds: policy?.scope.siteIds ?? [] });
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const options = useQuery({ queryKey: ["hr", "policies", "scope-options"], queryFn: hrPoliciesApi.scopeOptions, retry: false });
  // Ids come back lower-cased in a scope, so compare them lower-cased.
  const sites = (options.data?.sites ?? []).map((s) => ({ id: s.id.toLowerCase(), name: s.name }));

  const submit = async () => {
    if (sendingRef.current) return;
    const hidden = hiddenTextProblem(title, description);
    if (hidden) {
      setProblem(hidden);
      return;
    }
    const parsed = hrPolicyInputSchema.safeParse({ title, description, scope: { employmentTypes: scope.scopeEmploymentTypes, siteIds: scope.scopeSiteIds } });
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Check the form and try again.");
      return;
    }
    setProblem(null);
    setSending(true);
    sendingRef.current = true;
    try {
      if (policy) await hrPoliciesApi.update(policy.id, parsed.data);
      else await hrPoliciesApi.create(parsed.data);
      toast.success(policy ? "Policy saved." : "Policy added.");
      await qc.invalidateQueries({ queryKey: ["hr", "policies"] });
      sendingRef.current = false;
      onClose();
    } catch (err) {
      setProblem(policyErrorMessage(err, "Could not save. Try again."));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{policy ? "Edit policy" : "New policy"}</DialogTitle>
        <DialogDescription>{policy ? "Changing the title, description or who it applies to does not ask people to accept it again." : "Nobody is asked to accept it until you upload its first version."}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <FormSection title="Policy">
        <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
          <Label htmlFor={`${base}-title`}>
            Title
            <RequiredMark />
          </Label>
          <Input id={`${base}-title`} aria-required="true" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
          <Label htmlFor={`${base}-desc`}>Description</Label>
          <Textarea id={`${base}-desc`} rows={3} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        </FormSection>
        <FormSection title="Who it applies to">
          <div className={FORM_FIELD_FULL}>
            <ScopePicker id={`${base}-scope`} what="policy" value={scope} onChange={setScope} sites={sites} />
          </div>
        </FormSection>
        {options.isError && (
          <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-destructive">
            <span>Could not load the work sites.</span>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(options.refetch())}>
              Try again
            </Button>
          </div>
        )}
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {sending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
