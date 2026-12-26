/**
 * Settings → Attendance & Leave → Import & export (7.6). Super admin only: moves the workspace's HR
 * policy and its current HR records between two installations, or from a spreadsheet.
 *
 * Layout: a recommended-order guide, then ONE table of datasets (Setup, Records, Export only) with a
 * template, a download and an upload per row. Upload opens the dataset's flow in a row beneath it.
 *
 * Every upload is a two-step flow: PREVIEW is a dry run that writes nothing and lists what each row
 * would do; APPLY runs the same rows for real. A row that does not match a person, type or date is
 * reported and skipped; the other rows still apply.
 *
 * WHY A BLOB: a download is fetched with the app's authenticated client and saved from memory. An
 * <a href> to the API would carry no token here.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Download, FileUp, FileText, Sparkles, Upload } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { CSV_ACCEPT, FileDropzone, JSON_ACCEPT } from "../../components/ui/file-dropzone";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "../../components/ui/popover";
import { toast } from "../../components/ui/toaster";
import { exportStamp, saveBlob } from "../../lib/download";
import { holidayDateLabel } from "../../lib/holiday-groups";
import { parsePolicyPreview, type PolicyPreview, type PreviewCalendar } from "../../lib/policy-preview";
import { dataTransferApi, type TransferDataset, type TransferResult } from "../../services/attendance-api";
import { PolicyAiDraftDialog } from "./PolicyAiDraftDialog";
import { ResultSummary, ResultTable, serverMessage } from "./TransferResultView";

interface DatasetInfo {
  id: TransferDataset;
  label: string;
  columns: string;
  /** Takes a from/to range on download (at most 400 days). */
  ranged: boolean;
  /** Export only: it is imported somewhere else. */
  exportOnly?: boolean;
  json?: boolean;
  /** The API's canonical header names (data-transfer.service.ts), for the header-only template. */
  template?: readonly string[];
}

const PERSON = ["Email", "Employee code", "Name"] as const;

const DATASETS: DatasetInfo[] = [
  { id: "policy", label: "Policy configuration", columns: "JSON: attendance and leave settings, leave types, holiday calendars with their holidays. No secrets and no ids.", ranged: false, json: true },
  { id: "holidays", label: "Holidays", columns: "Calendar, Date, Name, Optional", ranged: false, template: ["Calendar", "Date", "Name", "Optional"] },
  { id: "leave-records", label: "Leave records", columns: "Email, Employee code, Name, Leave type, Start date, End date, Start half, End half, Status, Reason. Only approved rows are imported.", ranged: true, template: [...PERSON, "Leave type", "Start date", "End date", "Start half", "End half", "Status", "Reason"] },
  { id: "leave-balances", label: "Leave balances", columns: "Email, Employee code, Name, Leave type, Leave year, Balance. The balance is the target: applying the same file twice changes nothing.", ranged: false, template: [...PERSON, "Leave type", "Leave year", "Balance"] },
  { id: "wfh", label: "Work from home", columns: "Email, Employee code, Name, Date, Note. One row per approved day.", ranged: true, template: [...PERSON, "Date", "Note"] },
  { id: "optional-holidays", label: "Optional holidays taken", columns: "Email, Employee code, Name, Calendar, Date", ranged: false, template: [...PERSON, "Calendar", "Date"] },
  { id: "attendance", label: "Attendance", columns: "identifier, date, punch_in, punch_out, external_ref. Export only: import it under Attendance, Integrations, Import CSV.", ranged: true, exportOnly: true }
];

const BY_ID = new Map(DATASETS.map((d) => [d.id, d]));
const dataset = (id: TransferDataset) => BY_ID.get(id)!;

const GROUPS: Array<{ title: string; ids: TransferDataset[] }> = [
  { title: "Setup", ids: ["policy", "holidays", "optional-holidays"] },
  { title: "Records", ids: ["leave-records", "leave-balances", "wfh"] },
  { title: "Export only", ids: ["attendance"] }
];

/** The recommended order. `id` scrolls to that dataset's row; the employees step is a link instead. */
const ORDER: Array<{ label: string; id?: TransferDataset; to?: string; hint?: string }> = [
  { label: "Policy", id: "policy" },
  { label: "Holidays", id: "holidays" },
  { label: "Employees", to: "/app/users", hint: "Users, Import CSV" },
  { label: "Leave records", id: "leave-records" },
  { label: "Leave balances", id: "leave-balances" },
  { label: "Work from home", id: "wfh" },
  { label: "Optional holidays", id: "optional-holidays" },
  { label: "Attendance", id: "attendance", hint: "Export only" }
];

const rowDomId = (id: TransferDataset) => `transfer-row-${id}`;

/** Scroll to a dataset's row and put focus on its first button. A guide only: nothing is started. */
function goToRow(id: TransferDataset) {
  const row = document.getElementById(rowDomId(id));
  if (!row) return;
  row.scrollIntoView({ behavior: "smooth", block: "center" });
  row.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
}

export function DataTransferSection() {
  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-xs leading-5 text-muted-foreground">
        Move the workspace's HR policy and records between two installations. People are matched by email, then employee code, then a name only one person has. Nothing is invented: a row that does not match is reported and skipped.
      </p>
      <div className="rounded-lg border border-border bg-muted/20 p-3">
        <p className="text-sm font-medium">Recommended order when setting up a new workspace</p>
        <ol className="mt-2 grid gap-1 text-xs sm:flex sm:flex-wrap sm:items-center sm:gap-x-1" data-testid="transfer-order">
          {ORDER.map((step, i) => (
            <li key={step.label} className="flex items-center gap-1">
              <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] font-semibold tabular-nums" aria-hidden="true">
                {i + 1}
              </span>
              {step.to ? (
                <Link to={step.to} aria-label={`Go to ${step.label}`} className="focus-ring inline-flex min-h-[44px] items-center rounded-md px-1.5 font-medium text-primary hover:underline sm:min-h-8">
                  {step.label}
                  <span className="ml-1 font-normal text-muted-foreground">({step.hint})</span>
                </Link>
              ) : (
                <button type="button" aria-label={`Go to ${step.label}`} onClick={() => goToRow(step.id!)} className="focus-ring inline-flex min-h-[44px] items-center rounded-md px-1.5 font-medium text-foreground hover:bg-muted sm:min-h-8">
                  {step.label}
                  {step.hint && <span className="ml-1 font-normal text-muted-foreground">({step.hint})</span>}
                </button>
              )}
              {i < ORDER.length - 1 && <ChevronRight className="hidden h-3.5 w-3.5 text-muted-foreground sm:block" aria-hidden="true" />}
            </li>
          ))}
        </ol>
        <p className="mt-1.5 text-xs text-muted-foreground">This is a guide, not a wizard. Import leave records before balances, so the balance file reconciles last.</p>
      </div>
      <div className="min-w-0 overflow-x-auto rounded-lg border border-border" data-testid="transfer-datasets">
        <table className="block w-full text-left text-sm md:table md:min-w-[44rem]">
          <thead className="hidden bg-muted text-xs text-muted-foreground md:table-header-group">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">Dataset</th>
              <th scope="col" className="px-3 py-2 font-medium">Template</th>
              <th scope="col" className="px-3 py-2 font-medium">Download</th>
              <th scope="col" className="px-3 py-2 font-medium">Upload</th>
            </tr>
          </thead>
            {GROUPS.map((g) => (
              <tbody key={g.title} className="block md:table-row-group">
                <tr className="block border-t border-border bg-muted/30 md:table-row">
                  <th scope="rowgroup" colSpan={4} className="block px-3 py-1.5 text-left md:table-cell text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {g.title}
                  </th>
                </tr>
                {g.ids.map((id) => (
                  <DatasetRow key={id} info={dataset(id)} />
                ))}
              </tbody>
            ))}
        </table>
      </div>
    </div>
  );
}

// The API reads at most 1,000,000 characters and 5,000 rows (CSV_MAX_CHARS, CSV_MAX_ROWS).
const MAX_UPLOAD_BYTES = 1_000_000;

/** A blob download's error body is itself a Blob: read it to reach the server's message. */
async function blobErrorMessage(err: unknown, fallback: string): Promise<string> {
  const data = (err as { response?: { data?: unknown } })?.response?.data;
  if (data instanceof Blob) {
    try {
      const parsed = JSON.parse(await data.text()) as { message?: unknown };
      if (typeof parsed.message === "string" && parsed.message) return parsed.message;
    } catch {
      return fallback;
    }
    return fallback;
  }
  return serverMessage(err, fallback);
}

/** A header-only CSV (with the BOM the exports carry, so Excel reads it as UTF-8). */
function saveTemplate(info: DatasetInfo) {
  const csv = `${String.fromCodePoint(0xfeff)}${(info.template ?? []).join(",")}\r\n`;
  saveBlob(new Blob([csv], { type: "text/csv;charset=utf-8" }), `${info.id}-template.csv`);
}

function DatasetRow({ info }: Readonly<{ info: DatasetInfo }>) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [rangeOpen, setRangeOpen] = useState(false);
  const badRange = Boolean(from && to && to < from);
  const [open, setOpen] = useState(false);
  // Mounted on first open and then kept, so closing the row never throws away a half-done import.
  const [opened, setOpened] = useState(false);
  const download = useMutation({
    mutationFn: () => dataTransferApi.exportDataset(info.id, info.ranged ? { from, to } : undefined),
    onSuccess: (blob) => {
      saveBlob(blob, `${info.id}-${exportStamp()}.${info.json ? "json" : "csv"}`);
      setRangeOpen(false);
    },
    onError: async (err) => toast.error("Could not download the file", { description: await blobErrorMessage(err, "Try again in a moment.") })
  });
  const downloadLabel = download.isPending ? "Preparing…" : "Download";
  const toggle = () => {
    setOpened(true);
    setOpen((v) => !v);
    if (!open) requestAnimationFrame(() => document.getElementById(`tr-file-${info.id}`)?.focus());
  };
  return (
    <>
      <tr id={rowDomId(info.id)} className="flex scroll-mt-24 flex-wrap items-center gap-2 border-t border-border px-3 py-3 align-top md:table-row md:px-0 md:py-0">
        <td className="w-full min-w-0 md:table-cell md:w-auto md:px-3 md:py-3">
          <h3 className="text-sm font-semibold">{info.label}</h3>
          <p className="mt-0.5 max-w-prose text-xs text-muted-foreground">{info.columns}</p>
          {info.id === "policy" && <PolicyAiDraftDialog trigger={<Button variant="outline" size="sm" className="mt-2 min-h-[44px] sm:min-h-8"><Sparkles aria-hidden="true" />Draft from a document (AI)</Button>} />}
        </td>
        <td className="min-w-0 md:table-cell md:px-3 md:py-3">
          <TemplateCell info={info} />
        </td>
        <td className="min-w-0 md:table-cell md:px-3 md:py-3">
          {info.ranged ? (
            <Popover open={rangeOpen} onOpenChange={setRangeOpen}>
              <PopoverTrigger asChild>
                <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" disabled={download.isPending}>
                  <Download aria-hidden="true" />
                  {downloadLabel}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="start" className="grid w-72 gap-3">
                <div className="grid gap-1.5">
                  <Label htmlFor={`tr-from-${info.id}`}>From</Label>
                  <Input id={`tr-from-${info.id}`} type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="h-[44px] sm:h-9" />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor={`tr-to-${info.id}`}>To</Label>
                  <Input id={`tr-to-${info.id}`} type="date" min={from || undefined} value={to} onChange={(e) => setTo(e.target.value)} className="h-[44px] sm:h-9" />
                </div>
                {badRange && <p className="text-xs text-destructive" role="alert">The end date is before the start date.</p>}
                <p className="text-xs text-muted-foreground">Leave the dates empty for this year so far. At most 400 days at a time.</p>
                <Button className="min-h-[44px] sm:min-h-8" size="sm" disabled={download.isPending || badRange} onClick={() => download.mutate()}>
                  <Download aria-hidden="true" />
                  {downloadLabel}
                </Button>
              </PopoverContent>
            </Popover>
          ) : (
            <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" disabled={download.isPending} onClick={() => download.mutate()}>
              <Download aria-hidden="true" />
              {downloadLabel}
            </Button>
          )}
        </td>
        <td className="min-w-0 md:table-cell md:px-3 md:py-3">
          {info.exportOnly ? (
            <span className="text-xs text-muted-foreground">Not here</span>
          ) : (
            <Button variant={open ? "secondary" : "outline"} size="sm" className="min-h-[44px] sm:min-h-8" aria-expanded={open} aria-controls={`tr-upload-${info.id}`} onClick={toggle}>
              <Upload aria-hidden="true" />
              {open ? "Hide" : "Upload"}
            </Button>
          )}
        </td>
      </tr>
      {!info.exportOnly && (
        <tr id={`tr-upload-${info.id}`} hidden={!open} className={open ? "block md:table-row" : "hidden"}>
          <td colSpan={4} className="block min-w-0 border-t border-border bg-muted/10 px-3 py-3 md:table-cell">
            {opened && <UploadFlow info={info} />}
          </td>
        </tr>
      )}
    </>
  );
}

function TemplateCell({ info }: Readonly<{ info: DatasetInfo }>) {
  if (info.template) {
    return (
      <Button variant="outline" size="sm" className="min-h-[44px] sm:min-h-8" onClick={() => saveTemplate(info)}>
        <FileText aria-hidden="true" />
        Template
      </Button>
    );
  }
  if (info.json) return <p className="max-w-[12rem] text-xs text-muted-foreground">Download the policy from a workspace you already set up and use that file as the template.</p>;
  return <span className="text-xs text-muted-foreground">Not needed</span>;
}

function UploadFlow({ info }: Readonly<{ info: DatasetInfo }>) {
  const queryClient = useQueryClient();
  const doneRef = useRef<HTMLButtonElement>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const fileName = chosen?.name ?? "";
  const [content, setContent] = useState("");
  const [result, setResult] = useState<TransferResult | null>(null);

  const reset = () => {
    setChosen(null);
    setContent("");
    setResult(null);
  };
  const preview = useMutation({
    mutationFn: (text: string) => dataTransferApi.preview(info.id, text),
    onSuccess: setResult,
    onError: (err) => {
      toast.error("Could not read that file", { description: serverMessage(err, "Check the file and try again.") });
      reset();
    }
  });
  const apply = useMutation({
    mutationFn: () => dataTransferApi.apply(info.id, content),
    onSuccess: (r) => {
      setResult(r);
      // An import can change settings, leave types and balances, holidays, attendance and people.
      for (const key of ["attendance", "attendance-admin", "leave", "leave-admin", "settings", "users"]) queryClient.invalidateQueries({ queryKey: [key] }).catch(() => undefined);
      toast.success("Import done", { description: `${r.counts.applied} applied, ${r.counts.skipped} skipped.` });
    },
    onError: (err) => toast.error("Could not apply the import", { description: serverMessage(err, "Nothing was changed. Try again.") })
  });

  const choose = async (file: File | undefined) => {
    setResult(null);
    if (!file) return reset();
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error("That file is too large", { description: "Files up to about 1 MB (5,000 rows). Split it into smaller files and import each one." });
      return reset();
    }
    const text = await file.text();
    setChosen(file);
    setContent(text);
    preview.mutate(text);
  };
  const applied = result && !result.dryRun;
  useEffect(() => {
    if (applied) doneRef.current?.focus();
  }, [applied]);
  let status = "";
  if (preview.isPending) status = `Checking ${fileName}…`;
  else if (apply.isPending) status = "Applying…";
  else if (result) status = result.dryRun ? `Check finished: ${result.counts.total} rows. Nothing has changed yet.` : `Import applied: ${result.counts.applied} applied, ${result.counts.skipped} skipped.`;
  const nothingToApply = result ? result.counts.total === 0 || result.counts.errors >= result.counts.total : true;
  // Display only: the server's check below stays the source of truth for what changes.
  const policy = useMemo(() => (info.json && content ? parsePolicyPreview(content) : null), [info.json, content]);

  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid gap-1.5 sm:max-w-sm">
        <Label htmlFor={`tr-file-${info.id}`}>Upload a {info.json ? "JSON" : "CSV"} file</Label>
        <FileDropzone
          id={`tr-file-${info.id}`}
          files={chosen ? [chosen] : []}
          maxFiles={1}
          accept={info.json ? JSON_ACCEPT : CSV_ACCEPT}
          disabled={preview.isPending || apply.isPending}
          hint={`One ${info.json ? "JSON" : "CSV"} file, up to 1 MB`}
          onChange={([file]) => {
            // The read and the dry run both report their own errors; nothing is written yet.
            choose(file).catch(() => toast.error("Could not read that file"));
          }}
        />
        <p className="text-xs text-muted-foreground">The file is checked first. Nothing changes until you apply it.</p>
      </div>
      <p className="sr-only" role="status">{status}</p>
      {preview.isPending && <p className="text-xs text-muted-foreground" aria-hidden="true">Checking {fileName}…</p>}
      {policy && !applied && (policy.ok ? <PolicyPreviewView preview={policy.preview} /> : <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-xs" role="alert">{policy.message}</p>)}
      {result && (
        <div className="grid min-w-0 gap-3" data-testid={`transfer-result-${info.id}`}>
          <ResultSummary result={result} />
          <ResultTable rows={result.rows} />
          {result.notes.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5 text-xs text-muted-foreground">
              {result.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {!applied && (
              <Button className="min-h-[44px]" disabled={nothingToApply || apply.isPending} onClick={() => apply.mutate()}>
                <FileUp className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {apply.isPending ? "Applying…" : "Apply"}
              </Button>
            )}
            <Button ref={doneRef} variant="ghost" className="min-h-[44px]" disabled={apply.isPending} onClick={reset}>
              {applied ? "Done" : "Cancel"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

const TABLE_WRAP = "max-h-72 min-w-0 overflow-auto rounded-md border border-border";
const TH = "px-2 py-1.5 font-medium";
const TD = "px-2 py-1.5";

const more = (n: number) => (n > 0 ? <p className="text-xs text-muted-foreground">{n} more not shown.</p> : null);

/** What the policy file contains, read in the browser. The check below says what would change. */
function PolicyPreviewView({ preview }: Readonly<{ preview: PolicyPreview }>) {
  return (
    <div className="grid min-w-0 gap-4" data-testid="transfer-policy-preview">
      <section className="grid gap-1.5" aria-label="Leave types in the file">
        <h4 className="text-xs font-semibold">Leave types ({preview.leaveTypes.length})</h4>
        {preview.leaveTypes.length === 0 ? (
          <p className="text-xs text-muted-foreground">The file has no leave types.</p>
        ) : (
          <div className={TABLE_WRAP}>
            <table className="w-full min-w-[42rem] text-left text-xs">
              <thead className="sticky top-0 bg-muted text-muted-foreground">
                <tr>
                  {["Code", "Name", "Yearly quota", "Accrual", "Carry forward", "Who can take it", "Granted per event", "Paid"].map((h) => (
                    <th key={h} scope="col" className={TH}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.leaveTypes.map((t, i) => (
                  <tr key={`${t.code}-${i}`} className="border-t border-border">
                    <td className={`${TD} font-medium`}>{t.code}</td>
                    <td className={TD}>{t.name}</td>
                    <td className={TD}>{t.quota}</td>
                    <td className={TD}>{t.accrual}</td>
                    <td className={TD}>{t.carryForward}</td>
                    <td className={TD}>{t.who}</td>
                    <td className={TD}>{t.perEvent}</td>
                    <td className={TD}>{t.paid}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {more(preview.omitted.leaveTypes)}
      </section>
      <section className="grid gap-1.5" aria-label="Holiday calendars in the file">
        <h4 className="text-xs font-semibold">Holiday calendars ({preview.calendars.length})</h4>
        {preview.calendars.length === 0 ? (
          <p className="text-xs text-muted-foreground">The file has no holiday calendars.</p>
        ) : (
          <div className={TABLE_WRAP}>
            <table className="w-full min-w-[30rem] text-left text-xs">
              <thead className="sticky top-0 bg-muted text-muted-foreground">
                <tr>
                  <th scope="col" className={TH}>Name</th>
                  <th scope="col" className={TH}>Default</th>
                  <th scope="col" className={TH}>Public holidays</th>
                  <th scope="col" className={TH}>Optional</th>
                </tr>
              </thead>
              <tbody>
                {preview.calendars.map((c, i) => (
                  <CalendarRows key={`${c.name}-${i}`} calendar={c} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {more(preview.omitted.calendars)}
      </section>
      <SettingsList title="Attendance settings" rows={preview.attendanceSettings} more={preview.omitted.attendanceSettings} />
      <SettingsList title="Leave settings" rows={preview.leaveSettings} more={preview.omitted.leaveSettings} />
    </div>
  );
}

function CalendarRows({ calendar }: Readonly<{ calendar: PreviewCalendar }>) {
  const [open, setOpen] = useState(false);
  const total = calendar.publicCount + calendar.optionalCount;
  return (
    <>
      <tr className="border-t border-border">
        <td className={`${TD} font-medium`}>
          {total > 0 ? (
            <button type="button" className="focus-ring -mx-1 inline-flex min-h-[44px] items-center gap-1 rounded px-1 text-left sm:min-h-8" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              <ChevronRight className={`h-3.5 w-3.5 shrink-0 motion-safe:transition-transform ${open ? "rotate-90" : ""}`} aria-hidden="true" />
              {calendar.name}
            </button>
          ) : (
            calendar.name
          )}
        </td>
        <td className={TD}>{calendar.isDefault ? <Badge variant="info">Default</Badge> : "No"}</td>
        <td className={`${TD} tabular-nums`}>{calendar.publicCount}</td>
        <td className={`${TD} tabular-nums`}>{calendar.optionalText}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={4} className="bg-muted/20 px-3 py-2">
            <div className="grid gap-2 sm:grid-cols-2">
              {calendar.months.map((m) => (
                <div key={m.key}>
                  <p className="text-xs font-medium">{m.label}</p>
                  <ul className="mt-0.5 space-y-0.5 text-xs text-muted-foreground">
                    {m.items.map((h, i) => (
                      <li key={`${h.date}-${i}`}>
                        <span className="tabular-nums">{holidayDateLabel(h.date)}</span> {h.name}
                        {h.isOptional && <span> (optional)</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            {more(calendar.moreHolidays)}
          </td>
        </tr>
      )}
    </>
  );
}

function SettingsList({ title, rows, more: omitted }: Readonly<{ title: string; rows: PolicyPreview["attendanceSettings"]; more: number }>) {
  if (rows.length === 0) return null;
  return (
    <section className="grid gap-1.5" aria-label={title}>
      <h4 className="text-xs font-semibold">{title}</h4>
      <dl className="grid max-h-72 min-w-0 gap-x-4 gap-y-1 overflow-auto rounded-md border border-border p-2 text-xs sm:grid-cols-2">
        {rows.map((r) => (
          <div key={r.key} className="flex min-w-0 justify-between gap-2">
            <dt className="min-w-0 text-muted-foreground">{r.label}</dt>
            <dd className="min-w-0 break-words text-right font-medium">{r.value}</dd>
          </div>
        ))}
      </dl>
      {more(omitted)}
    </section>
  );
}
