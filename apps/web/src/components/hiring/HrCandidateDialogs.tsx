/** Reject, write an email and edit details: the candidate page's sheets. */
import { useMutation } from "@tanstack/react-query";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { hrApplicationRejectSchema, hrCandidateEmailSchema, hrCandidateUpdateSchema, type HrApplicationView, type HrNamed } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { personValues, type PersonDraft } from "../../lib/hr-hiring";
import { serverMessage } from "../../lib/payroll";
import { hrHiringApi } from "../../services/hr-hiring-api";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { HrPersonFields } from "./HrPersonFields";

/** Runs one write and hands the server's new view back to the page. */
export type ApplicationWrite = (run: () => Promise<HrApplicationView>, done: string) => Promise<unknown>;

function useSheetSave(write: ApplicationWrite, onClose: () => void) {
  const [problem, setProblem] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: ({ run, done }: { run: () => Promise<HrApplicationView>; done: string }) => write(run, done),
    onSuccess: onClose,
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  return { save, problem, setProblem };
}

export function HrRejectSheet({ application, reasons, write, onClose }: Readonly<{ application: HrApplicationView; reasons: HrNamed[]; write: ApplicationWrite; onClose: () => void }>) {
  const [reasonId, setReasonId] = useState("");
  const [note, setNote] = useState("");
  const [emailCandidate, setEmailCandidate] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { save, problem } = useSheetSave(write, onClose);
  const submit = () => {
    const parsed = hrApplicationRejectSchema.safeParse({ fromStageId: application.stageId, reasonId, note, emailCandidate });
    if (!parsed.success) {
      const found = fieldErrors(parsed.error.issues);
      setErrors(found.reasonId ? { ...found, reasonId: "Choose a reason." } : found);
      return;
    }
    setErrors({});
    save.mutate({ run: () => hrHiringApi.reject(application.id, parsed.data), done: "Marked as not selected" });
  };
  return (
    <HrSheetForm title={`Reject ${application.name}?`} description="You can reopen the application later." onClose={onClose} onSubmit={submit} saving={save.isPending} problem={problem} action="Reject">
      <HrField label="Reason" required error={errors.reasonId} help="Kept for the hiring team and the numbers. Never sent.">
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={reasonId} onChange={(e) => setReasonId(e.target.value)}>
            <option value="">Choose a reason</option>
            {reasons.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Internal note" error={errors.note} help="For the hiring team only. Never sent.">{(p) => <Textarea {...p} rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
      <div className="flex min-h-[44px] items-start gap-3">
        <Checkbox id="hr-reject-email" className="mt-0.5" checked={emailCandidate} onCheckedChange={(v) => setEmailCandidate(v === true)} />
        <Label htmlFor="hr-reject-email">Send the “not selected” email. It does not say why.</Label>
      </div>
    </HrSheetForm>
  );
}

export function HrEmailSheet({ application, write, onClose }: Readonly<{ application: HrApplicationView; write: ApplicationWrite; onClose: () => void }>) {
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [drafted, setDrafted] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { save, problem, setProblem } = useSheetSave(write, onClose);
  const draft = useMutation({
    mutationFn: () => hrHiringApi.draftUpdate(application.id),
    onSuccess: (text) => {
      setSubject(text.subject);
      setBody(text.body);
      setDrafted(true);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not draft an update. Try again."))
  });
  const submit = () => {
    const parsed = hrCandidateEmailSchema.safeParse({ subject, body });
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error.issues));
      return;
    }
    setErrors({});
    save.mutate({ run: () => hrHiringApi.email(application.id, parsed.data), done: "Email sent" });
  };
  const firstName = application.name.trim().split(/\s+/)[0];
  const frame = `The email starts with “Hi ${firstName}” and ends with your company name, so write only the message between them.`;
  return (
    <HrSheetForm title={`Email ${application.name}`} description={frame} onClose={onClose} onSubmit={submit} saving={save.isPending} problem={problem} action="Send email">
      {application.can.draftUpdate && (
        <div className="grid gap-1">
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={draft.isPending || Boolean(subject.trim() || body.trim())} onClick={() => draft.mutate()}>
            <Sparkles className="mr-1.5 h-4 w-4 text-primary" aria-hidden="true" />
            {draft.isPending ? "Drafting..." : "Draft an update"}
          </Button>
          <p className="text-xs text-muted-foreground">Uses their first name, the job, the stage and the days waiting. It never gives a reason or promises a result.</p>
        </div>
      )}
      <HrField label="Subject" required error={errors.subject}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={subject} onChange={(e) => setSubject(e.target.value)} />}</HrField>
      <HrField label="Message" required error={errors.body} help={drafted ? "Drafted by AI. Edit it as you like." : undefined}>{(p) => <Textarea {...p} rows={10} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} />}</HrField>
    </HrSheetForm>
  );
}

export function HrDetailsSheet({ application, write, onClose }: Readonly<{ application: HrApplicationView; write: ApplicationWrite; onClose: () => void }>) {
  const [d, setD] = useState<PersonDraft>({
    name: application.name,
    email: application.contact?.email ?? "",
    phone: application.contact?.phone ?? "",
    currentCompany: application.currentCompany,
    currentTitle: application.currentTitle,
    experienceYears: application.experienceYears === null ? "" : String(application.experienceYears),
    noticeDays: application.noticeDays === null ? "" : String(application.noticeDays),
    location: application.location
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const { save, problem } = useSheetSave(write, onClose);
  const submit = () => {
    const parsed = hrCandidateUpdateSchema.safeParse(personValues(d));
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error.issues));
      return;
    }
    setErrors({});
    save.mutate({ run: () => hrHiringApi.details(application.id, parsed.data), done: "Saved" });
  };
  return (
    <HrSheetForm title="Edit details" onClose={onClose} onSubmit={submit} saving={save.isPending} problem={problem}>
      <HrPersonFields value={d} errors={errors} onChange={(patch) => setD((now) => ({ ...now, ...patch }))} />
    </HrSheetForm>
  );
}
