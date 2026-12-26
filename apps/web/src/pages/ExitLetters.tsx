/** /app/people/exits/:exitId/letters. Relieving and experience letters on the phase 5 letter engine (mockup screen 3). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, Download, FileText } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import {
  hrStaffLetterCreateSchema,
  hrStaffLetterUpdateSchema,
  type HrStaffLetterKind,
  type HrStaffLetterList,
  type HrStaffLetterView,
  HR_CLEARANCE_AREA_LABELS,
  type HrExitLetter,
  type HrExitWork
} from "@timesheet/shared";
import { NoteBox, PersonHeader, Tag, WorkCard } from "../components/exit-work/exit-ui";
import { HrLetterSheet } from "../components/hiring/HrLetter";
import { errorStatus, useHrWrite } from "../components/joining/use-hr-write";
import { HrConfirmDialog, HrField, HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { saveBlob } from "../lib/download";
import { leaverLine, nameList } from "../lib/hr-exit-work";
import { fieldErrors } from "../lib/hr-organisation";
import { runInBackground } from "../lib/run-in-background";
import { hrExitWorkApi, hrExitWorkKey } from "../services/hr-exit-work-api";
import { HR_JOINING_KEY, hrJoiningApi } from "../services/hr-joining-api";

type Kind = HrExitLetter["kind"];
const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  { value: "RELIEVING", label: "Relieving" },
  { value: "EXPERIENCE", label: "Experience" }
];

export function ExitLettersPage() {
  const { exitId = "" } = useParams();
  const work = useQuery({ queryKey: hrExitWorkKey(exitId), queryFn: () => hrExitWorkApi.work(exitId), retry: false });
  const header = (name: string) => (
    <HrPageHeader
      title={name ? `Letters for ${name}` : "Letters"}
      icon={FileText}
      description="Relieving and experience letters, from your templates."
      actions={
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to={`/app/people/exits/${encodeURIComponent(exitId)}`}>
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Back to the exit
          </Link>
        </Button>
      }
    />
  );
  const data = work.data;
  if (work.isLoading) return <div className="grid min-w-0 gap-5">{header("")}<Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the letters" /></div>;
  const missing = errorStatus(work.error) === 404 || (data && !data.letters);
  if (missing) {
    return (
      <div className="grid min-w-0 gap-5">
        {header("")}
        <HrEmptyState icon={FileText} title="A letter cannot be made yet" description="Relieving and experience letters need an accepted or finished exit." action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/people/exits">Open exits</Link></Button>} />
      </div>
    );
  }
  if (!data) return <div className="grid min-w-0 gap-5">{header("")}<HrLoadError error={work.error} fallback="The exit could not be loaded." onRetry={() => work.refetch()} /></div>;
  return (
    <div className="grid min-w-0 gap-5">
      {header(data.person.name)}
      <PersonHeader person={data.person} line={leaverLine(data)} />
      <Letters work={data} />
    </div>
  );
}

function Letters({ work }: Readonly<{ work: HrExitWork }>) {
  const [params, setParams] = useSearchParams();
  const kind: Kind = params.get("kind") === "EXPERIENCE" ? "EXPERIENCE" : "RELIEVING";
  const personId = work.person.id;
  const listKey = [...HR_JOINING_KEY, "letters", "people", personId];
  const list = useQuery({ queryKey: listKey, queryFn: () => hrJoiningApi.letters("people", personId), retry: false, refetchOnWindowFocus: false });
  const row = list.data?.items.find((l) => l.kind === kind);
  const saved = useQuery({ queryKey: [...HR_JOINING_KEY, "letter", row?.id ?? "none"], queryFn: () => hrJoiningApi.letter(row!.id), enabled: Boolean(row), retry: false, refetchOnWindowFocus: false });
  if (list.isLoading || (row && saved.isLoading)) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the letter" />;
  if (!list.data) return <HrLoadError error={list.error} fallback="The letters could not be loaded." onRetry={() => list.refetch()} />;
  if (row && !saved.data) return <HrLoadError error={saved.error} fallback="The letter could not be loaded." onRetry={() => saved.refetch()} />;
  const choose = (next: Kind) => setParams(next === "EXPERIENCE" ? { kind: next } : {}, { replace: true });
  return <Editor key={`${kind}:${saved.data?.id ?? "new"}:${saved.data?.seen ?? 0}`} work={work} kind={kind} choose={choose} list={list.data} letter={row ? (saved.data ?? null) : null} listKey={listKey} />;
}

function issuedText(letter: HrStaffLetterView, by: string | undefined): string {
  const filed = letter.filed ? `Filed in their documents as ${letter.code}.` : "The copy for their documents is still being made.";
  return by ? `Issued by ${by}. ${filed}` : `Issued. ${filed}`;
}

/** Why a warning only: an open area never stops a letter. */
function openAreas(work: HrExitWork): string {
  const open = work.areas.filter((a) => a.state === "OPEN").map((a) => HR_CLEARANCE_AREA_LABELS[a.area]);
  return nameList(open, "and");
}

function Editor({ work, kind, choose, list, letter, listKey }: Readonly<{ work: HrExitWork; kind: Kind; choose: (k: Kind) => void; list: HrStaffLetterList; letter: HrStaffLetterView | null; listKey: readonly unknown[] }>) {
  const qc = useQueryClient();
  const templates = list.options.templates.filter((t) => t.kind === (kind as HrStaffLetterKind));
  const [templateId, setTemplateId] = useState("");
  const [letterDate, setLetterDate] = useState(() => letter?.letterDate ?? work.today);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const write = useHrWrite<HrStaffLetterView>("The letter could not be saved. Try again.");
  const rules = work.letters?.find((l) => l.kind === kind);
  const chosen = templates.find((t) => t.id === templateId);
  const done = async (next: HrStaffLetterView) => {
    qc.setQueryData([...HR_JOINING_KEY, "letter", next.id], next);
    await Promise.all([qc.invalidateQueries({ queryKey: listKey }), qc.invalidateQueries({ queryKey: hrExitWorkKey(work.exitId) })]);
  };
  const fields = () => ({
    personName: letter?.personName ?? list.options.suggested.personName,
    body: chosen?.body ?? letter?.body ?? templates[0]?.body ?? "",
    letterDate,
    skillCategory: letter?.skillCategory ?? list.options.suggested.skillCategory,
    contractEndsOn: letter?.contractEndsOn ?? null,
    confirmedOn: letter?.confirmedOn ?? null
  });
  const save = () => {
    const parsed = letter ? hrStaffLetterUpdateSchema.safeParse({ seen: letter.seen, ...fields() }) : hrStaffLetterCreateSchema.safeParse({ kind, ...fields() });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return;
    const send = letter
      ? () => hrJoiningApi.updateLetter(letter.id, parsed.data as Parameters<typeof hrJoiningApi.updateLetter>[1])
      : () => hrJoiningApi.createLetter("people", work.person.id, parsed.data as Parameters<typeof hrJoiningApi.createLetter>[2]);
    write.run(send, (next) => {
      toast.success("Draft saved.");
      runInBackground(done(next));
    });
  };
  const issue = () => {
    setConfirm(false);
    if (!letter) return;
    write.run(() => hrJoiningApi.issueLetter(letter.id, letter.seen), (next) => {
      toast.success("Letter issued.");
      runInBackground(done(next));
    });
  };
  const download = () => {
    if (letter) write.run(async () => {
      saveBlob(await hrJoiningApi.letterPdf(letter.id), `${letter.code}.pdf`);
      return letter;
    });
  };
  const issued = letter?.status === "ISSUED";
  const open = openAreas(work);
  const preview = (
    <WorkCard title="Preview" order={2} badge={<Tag tone={issued ? "success" : "muted"}>{issued ? "Issued" : "Draft"}</Tag>}>
      {letter?.parts ? <HrLetterSheet company="" parts={letter.parts} pay={{ currency: "INR", lines: [] }} /> : <p className="text-sm text-muted-foreground">Save the draft to see it filled in.</p>}
      {letter && letter.missing.length > 0 && <p role="status" className="text-sm text-warning-ink">Some values are missing, so it cannot be issued yet.</p>}
      <p className="text-xs text-muted-foreground">Highlighted text is filled in from the record. No reason for leaving, type of exit or rehire remark is ever printed.</p>
    </WorkCard>
  );
  if (issued) {
    return (
      <div className="grid min-w-0 gap-4">
        <KindTabs kind={kind} choose={choose} />
        <NoteBox tone="ok" role="status">{issuedText(letter, rules?.letter?.issuedBy?.name)}</NoteBox>
        {letter.can.download && (
          <div>
            <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={download}>
              <Download className="h-4 w-4" aria-hidden="true" />
              Download PDF
            </Button>
          </div>
        )}
        {write.problem && <p role="alert" className="text-sm text-destructive">{write.problem}</p>}
        {preview}
      </div>
    );
  }
  const mayWrite = letter ? letter.can.edit : list.can.create && Boolean(rules?.can.make);
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
      <div className="grid min-w-0 gap-4">
        <WorkCard title="Letter" order={1}>
          <KindTabs kind={kind} choose={choose} />
          <HrField label="Template">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                <option value="">{letter ? "Keep the text of this draft" : (templates[0]?.name ?? "No template")}</option>
                {templates.filter((t, i) => letter || i > 0).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Letter date" required error={errors.letterDate}>
            {(p) => <Input {...p} type="date" className="min-h-[44px]" value={letterDate} onChange={(e) => setLetterDate(e.target.value)} />}
          </HrField>
        </WorkCard>
        {rules?.why && <NoteBox tone="warn">{rules.why}</NoteBox>}
        {open && <NoteBox tone="warn">{`Clearance is still open: ${open}. This is a warning only; it does not stop the letter.`}</NoteBox>}
        {!work.person.active && <NoteBox>{`${work.person.name} can no longer sign in. Download the PDF and pass it on. A copy is filed under Documents.`}</NoteBox>}
        {Object.entries(errors).some(([k]) => k !== "letterDate") && <p role="alert" className="text-sm text-destructive">{Object.values(errors)[0]}</p>}
        {write.problem && <p role="alert" className="text-sm text-destructive">{write.problem}</p>}
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-[44px]" disabled={write.pending || !letter?.can.issue || letter.missing.length > 0} onClick={() => setConfirm(true)}>
            <Check className="h-4 w-4" aria-hidden="true" />
            Issue letter
          </Button>
          <Button variant="outline" className="min-h-[44px]" disabled={write.pending || !mayWrite} onClick={save}>Save draft</Button>
        </div>
      </div>
      {preview}
      <HrConfirmDialog open={confirm} title="Issue this letter?" body="The text and the values are fixed from then on. To change it you make a new version." action="Issue" onClose={() => setConfirm(false)} onConfirm={issue} />
    </div>
  );
}

function KindTabs({ kind, choose }: Readonly<{ kind: Kind; choose: (k: Kind) => void }>) {
  return (
    <div role="group" aria-label="Kind of letter" className="flex w-fit gap-1 rounded-lg bg-muted p-1">
      {KINDS.map((k) => (
        <button key={k.value} type="button" aria-pressed={kind === k.value} onClick={() => choose(k.value)} className={`focus-ring min-h-[44px] rounded-md px-4 text-sm font-medium ${kind === k.value ? "bg-card shadow-xs" : "text-muted-foreground"}`}>
          {k.label}
        </button>
      ))}
    </div>
  );
}
