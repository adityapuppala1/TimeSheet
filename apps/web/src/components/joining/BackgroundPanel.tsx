/** The background check: status, who does it, the person's agreement, a note for HR and one report. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { HR_BACKGROUND_STATUS_LABELS, hrBackgroundCheckSchema, hrBackgroundStatuses, type HrBackgroundCheckView, type HrBackgroundStatus, type HrJoiningSubject } from "@timesheet/shared";
import { longDay } from "../../lib/hr-requisitions";
import { hrDocumentsApi } from "../../services/hr-api";
import { runInBackground } from "../../lib/run-in-background";
import { HR_JOINING_KEY, hrJoiningApi } from "../../services/hr-joining-api";
import { HrProblem } from "../hiring/HrConflict";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { FileDropzone } from "../ui/file-dropzone";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { Load, Panel } from "./joining-ui";
import { useHrWrite } from "./use-hr-write";

const checkKey = (subject: HrJoiningSubject, id: string) => [...HR_JOINING_KEY, "background", subject, id];

export function BackgroundPanel({ subject, id, quiet = false }: Readonly<{ subject: HrJoiningSubject; id: string; quiet?: boolean }>) {
  const q = useQuery({ queryKey: checkKey(subject, id), queryFn: () => hrJoiningApi.background(subject, id), retry: false, refetchOnWindowFocus: false });
  return (
    <Load q={q} fallback="The background check could not be loaded." quiet={quiet}>
      {(view) => <Check key={view.seen} subject={subject} id={id} view={view} reload={() => q.refetch()} />}
    </Load>
  );
}

function Check({ subject, id, view, reload }: Readonly<{ subject: HrJoiningSubject; id: string; view: HrBackgroundCheckView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [form, setForm] = useState({ status: view.status, provider: view.provider, agreed: view.agreed, note: view.note });
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrBackgroundCheckView>("The check could not be saved. Try again.");
  const upload = useHrWrite<HrBackgroundCheckView>("The report could not be sent. Try again.");
  const download = useHrWrite("The report could not be opened. Try again.");
  const set = (next: HrBackgroundCheckView) => qc.setQueryData(checkKey(subject, id), next);
  const submit = () => {
    const parsed = hrBackgroundCheckSchema.safeParse({ seen: view.seen, ...form });
    setErrors(parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])));
    if (!parsed.success) return;
    write.run(() => hrJoiningApi.saveBackground(subject, id, parsed.data), (next) => {
      set(next);
      toast.success("Saved.");
    });
  };
  const shown = view.can.see;
  const report = view.report;
  const open = () =>
    report &&
    download.run(() => hrDocumentsApi.download({ id: report.documentId, fileName: "background-report.pdf" }));
  return (
    <Panel title="Background check" id="background" badge={<Badge variant="muted">{shown ? HR_BACKGROUND_STATUS_LABELS[view.status] : "Recorded by HR"}</Badge>}>
      {!shown && <p className="text-sm text-muted-foreground">A check is kept for this person. Its status is shown only to people allowed to see it.</p>}
      {shown && !view.can.edit && (
        <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{view.seen === 0 ? "No check was kept for this person." : [view.provider && "Checked by " + view.provider, view.note].filter(Boolean).join("\n") || "This check can no longer be changed."}</p>
      )}
      {view.can.edit && (
        <form
          noValidate
          aria-label="Background check"
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <HrField label="Status" error={errors.status}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as HrBackgroundStatus })}>
                {hrBackgroundStatuses.map((s) => <option key={s} value={s}>{HR_BACKGROUND_STATUS_LABELS[s]}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Who does the check" error={errors.provider}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} />}</HrField>
          <div className="grid gap-1">
            <div className="flex min-h-[44px] items-center gap-3">
              <Checkbox id={`agreed-${id}`} checked={form.agreed} onCheckedChange={(v) => setForm({ ...form, agreed: v === true })} />
              <Label htmlFor={`agreed-${id}`}>The person agreed to the check</Label>
            </div>
            {errors.agreed && <p role="alert" className="text-sm text-destructive">{errors.agreed}</p>}
          </div>
          <HrField label="Note for HR" help="Stored encrypted." error={errors.note}>{(p) => <Textarea {...p} rows={3} maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}</HrField>
          <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); } : undefined} />
          <Button type="submit" className="min-h-[44px] justify-self-start" disabled={write.pending}>{write.pending ? "Saving..." : "Save check"}</Button>
        </form>
      )}
      {report && (
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <span>{`Report added ${longDay(report.uploadedAt)}. The person does not see it.`}</span>
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={download.pending} onClick={open}>Download report</Button>
        </div>
      )}
      <HrProblem text={download.problem} />
      {view.can.edit && (
        <div className="grid min-w-0 gap-2">
          <FileDropzone files={files} onChange={setFiles} maxFiles={1} accept={{ "application/pdf": [".pdf"], "image/*": [".png", ".jpg", ".jpeg"] }} hint={report ? "A new report replaces this one" : "The report, one file"} />
          <HrProblem text={upload.problem} />
          {files.length > 0 && (
            <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={upload.pending} onClick={() => upload.run(() => hrJoiningApi.uploadReport(subject, id, files[0]), (next) => { setFiles([]); set(next); })}>
              {upload.pending ? "Sending..." : "Add report"}
            </Button>
          )}
        </div>
      )}
    </Panel>
  );
}
