/** Import candidates from a CSV: a dry run shows what is wrong row by row, and nothing is added while anything is. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download } from "lucide-react";
import Papa from "papaparse";
import { useState } from "react";
import { HR_CANDIDATE_IMPORT_MAX, type HrCandidateImportInput, type HrCandidateImportResult, type HrNamed } from "@timesheet/shared";
import { downloadText } from "../../lib/csv-export";
import { candidateCsvHeader, candidateCsvRows, candidateCsvSample } from "../../lib/hr-hiring";
import { serverMessage } from "../../lib/payroll";
import { hrHiringApi, refreshRecruiting } from "../../services/hr-hiring-api";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { CSV_ACCEPT, FileDropzone } from "../ui/file-dropzone";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";
import { useOpenJobChoices } from "./HrAddCandidate";

export function HrImportCandidatesSheet({ sources, onClose }: Readonly<{ sources: HrNamed[]; onClose: () => void }>) {
  const qc = useQueryClient();
  const jobs = useOpenJobChoices(true);
  const [jobId, setJobId] = useState("");
  const [sourceId, setSourceId] = useState("");
  const [rows, setRows] = useState<HrCandidateImportInput["rows"]>([]);
  const [informed, setInformed] = useState(false);
  const [check, setCheck] = useState<HrCandidateImportResult | null>(null);
  const [chosen, setChosen] = useState<File[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  const send = useMutation({
    mutationFn: (dryRun: boolean) => hrHiringApi.importRows({ jobId, dryRun, sourceId: sourceId || null, personInformed: true, rows }),
    onMutate: () => setProblem(null),
    onSuccess: (result, dryRun) => {
      if (dryRun || result.errors.length > 0) {
        setCheck(result);
        return;
      }
      toast.success(`${result.added} added`);
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not import the file. Try again."))
  });

  const read = (file: File) => {
    setCheck(null);
    setProblem(null);
    Papa.parse<Record<string, unknown>>(file, {
      header: true,
      skipEmptyLines: true,
      transformHeader: candidateCsvHeader,
      complete: (parsed) => {
        const next = candidateCsvRows(parsed.data);
        setRows(next);
        if (next.length === 0) setProblem("The file has no rows.");
        else if (next.length > HR_CANDIDATE_IMPORT_MAX) setProblem(`Import up to ${HR_CANDIDATE_IMPORT_MAX} people at a time.`);
      }
    });
  };
  const pick = (files: File[]) => {
    setChosen(files);
    if (files[0]) return read(files[0]);
    setRows([]);
    setCheck(null);
    setProblem(null);
  };
  const ready = jobId !== "" && informed && rows.length > 0 && rows.length <= HR_CANDIDATE_IMPORT_MAX;
  const clean = check !== null && check.errors.length === 0;

  return (
    <HrSheet
      open
      onOpenChange={(o) => !o && !send.isPending && onClose()}
      title="Import candidates"
      description="One row per person. The file is checked before anything is added."
      footer={
        <>
          <Button variant="outline" className="min-h-[44px]" disabled={send.isPending} onClick={onClose}>Cancel</Button>
          <Button variant={clean ? "outline" : "default"} className="min-h-[44px]" disabled={!ready || send.isPending} onClick={() => send.mutate(true)}>Check the file</Button>
          <Button className="min-h-[44px]" disabled={!ready || !clean || check.added === 0 || send.isPending} onClick={() => send.mutate(false)}>Import</Button>
        </>
      }
    >
      <div className="grid min-w-0 gap-3">
        <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => downloadText("candidates-sample.csv", candidateCsvSample())}>
          <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
          Download sample
        </Button>
        <HrField label="Job" required>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={jobId} onChange={(e) => { setJobId(e.target.value); setCheck(null); }}>
              <option value="">Choose a job</option>
              {(jobs.data ?? []).filter((j) => j.canAdd).map((j) => <option key={j.id} value={j.id}>{`${j.code}, ${j.title}`}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Where they came from">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={sourceId} onChange={(e) => { setSourceId(e.target.value); setCheck(null); }}>
              <option value="">Import</option>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="CSV file" required help={rows.length > 0 ? `${rows.length} rows read.` : undefined}>
          {(p) => <FileDropzone {...p} files={chosen} onChange={pick} maxFiles={1} accept={CSV_ACCEPT} disabled={send.isPending} hint={`One CSV file, up to ${HR_CANDIDATE_IMPORT_MAX} people`} />}
        </HrField>
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id="hr-import-informed" checked={informed} onCheckedChange={(v) => setInformed(v === true)} />
          <Label htmlFor="hr-import-informed">These people know their details are being used here</Label>
        </div>
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <div aria-live="polite" className="grid min-w-0 gap-2">
          {check && <p className="text-sm">{`${check.added} to add, ${check.skipped} already applied, ${check.errors.length} with a problem.`}</p>}
          {check && check.errors.length > 0 && (
            <>
              <p className="text-sm text-destructive">Nothing is added until these rows are fixed.</p>
              <ul aria-label="Rows with a problem" className="grid gap-1 text-sm">
                {check.errors.map((e) => <li key={`${e.row}-${e.message}`} className="break-words">{`Row ${e.row}: ${e.message}`}</li>)}
              </ul>
            </>
          )}
        </div>
      </div>
    </HrSheet>
  );
}
