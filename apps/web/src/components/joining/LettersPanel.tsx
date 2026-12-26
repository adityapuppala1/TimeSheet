/** Appointment and confirmation letters of a joiner or an employee: draft, preview, issue, revise, download. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import {
  HR_SKILL_CATEGORY_LABELS,
  HR_STAFF_LETTER_KIND_LABELS,
  HR_STAFF_LETTER_PLACEHOLDER_LABELS,
  HR_STAFF_LETTER_STATUS_LABELS,
  hrSkillCategories,
  hrStaffLetterCreateSchema,
  hrStaffLetterUpdateSchema,
  hrStaffLetterUsesPay,
  type HrJoiningSubject,
  type HrOfferPay,
  type HrSkillCategory,
  type HrStaffLetterKind,
  type HrStaffLetterList,
  type HrStaffLetterView
} from "@timesheet/shared";
import { localDateKey } from "../../lib/attendance-team";
import { saveBlob } from "../../lib/download";
import { hrExpiryDay } from "../../lib/hr-documents";
import { longDay } from "../../lib/hr-requisitions";
import { fieldErrors } from "../../lib/hr-organisation";
import { runInBackground } from "../../lib/run-in-background";
import { HR_JOINING_KEY, hrJoiningApi } from "../../services/hr-joining-api";
import { HrProblem } from "../hiring/HrConflict";
import { HrLetterSheet } from "../hiring/HrLetter";
import { HrConfirmDialog, HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { Load, Panel } from "./joining-ui";
import { PayEditor } from "./PayEditor";
import { useHrWrite } from "./use-hr-write";

const listKey = (subject: HrJoiningSubject, id: string) => [...HR_JOINING_KEY, "letters", subject, id];
const letterKey = (id: string) => [...HR_JOINING_KEY, "letter", id];
const EMPTY_PAY: HrOfferPay = { currency: "INR", lines: [{ label: "Basic", amount: Number.NaN, basic: true }] };
// The form's starting value only: the server holds the date rules.
const today = () => localDateKey(new Date().toISOString());

export function LettersPanel({ subject, id, quiet = false }: Readonly<{ subject: HrJoiningSubject; id: string; quiet?: boolean }>) {
  const q = useQuery({ queryKey: listKey(subject, id), queryFn: () => hrJoiningApi.letters(subject, id), retry: false, refetchOnWindowFocus: false });
  return (
    <Load q={q} fallback="The letters could not be loaded." quiet={quiet}>
      {(list) => <Letters subject={subject} id={id} list={list} />}
    </Load>
  );
}

type Open = { mode: "new" } | { mode: "view"; letterId: string } | null;

function Letters({ subject, id, list }: Readonly<{ subject: HrJoiningSubject; id: string; list: HrStaffLetterList }>) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<Open>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: listKey(subject, id) });
  return (
    <Panel
      title="Letters"
      id="letters"
      actions={list.can.create && open?.mode !== "new" ? (
        <Button className="min-h-[44px]" onClick={() => setOpen({ mode: "new" })}>
          <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
          New letter
        </Button>
      ) : undefined}
    >
      {list.items.length === 0 && <p className="text-sm text-muted-foreground">No letters yet.</p>}
      <ul className="grid min-w-0 gap-2">
        {list.items.map((l) => (
          <li key={l.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2">
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold">{`${HR_STAFF_LETTER_KIND_LABELS[l.kind]} · ${l.code} · version ${l.version}`}</p>
              <p className="text-xs text-muted-foreground">{[`Dated ${hrExpiryDay(l.letterDate)}`, l.issuedAt && `issued ${longDay(l.issuedAt)}`].filter(Boolean).join(" · ")}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={l.status === "ISSUED" ? "success" : "muted"}>{HR_STAFF_LETTER_STATUS_LABELS[l.status]}</Badge>
              <Button variant="outline" className="min-h-[44px]" aria-label={`Open ${l.code} version ${l.version}`} onClick={() => setOpen({ mode: "view", letterId: l.id })}>Open</Button>
            </div>
          </li>
        ))}
      </ul>
      {open?.mode === "new" && (
        <NewLetter
          subject={subject}
          id={id}
          list={list}
          onCancel={() => setOpen(null)}
          onDone={async (letter) => {
            qc.setQueryData(letterKey(letter.id), letter);
            setOpen({ mode: "view", letterId: letter.id });
            await refresh();
          }}
        />
      )}
      {open?.mode === "view" && <Letter key={open.letterId} letterId={open.letterId} refresh={refresh} onClose={() => setOpen(null)} onOpen={(letterId) => setOpen({ mode: "view", letterId })} />}
    </Panel>
  );
}

interface LetterForm {
  personName: string;
  body: string;
  letterDate: string;
  skillCategory: HrSkillCategory | null;
  contractEndsOn: string;
  confirmedOn: string;
  pay: HrOfferPay | null;
}

function payload(form: LetterForm) {
  const usesPay = hrStaffLetterUsesPay(form.body);
  return {
    personName: form.personName,
    body: form.body,
    letterDate: form.letterDate,
    skillCategory: form.skillCategory,
    contractEndsOn: form.contractEndsOn || null,
    confirmedOn: form.confirmedOn || null,
    ...(usesPay && form.pay ? { pay: form.pay } : {})
  };
}

function LetterFields({ kind, form, set, errors, payHidden }: Readonly<{ kind: HrStaffLetterKind; form: LetterForm; set: (patch: Partial<LetterForm>) => void; errors: Record<string, string>; payHidden: boolean }>) {
  return (
    <>
      <HrField label="Name in the letter" required error={errors.personName}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={form.personName} onChange={(e) => set({ personName: e.target.value })} />}</HrField>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <HrField label="Date of the letter" required error={errors.letterDate}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={form.letterDate} onChange={(e) => set({ letterDate: e.target.value })} />}</HrField>
        <HrField label="Skill category" error={errors.skillCategory}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={form.skillCategory ?? ""} onChange={(e) => set({ skillCategory: (e.target.value || null) as HrSkillCategory | null })}>
              <option value="">Not set</option>
              {hrSkillCategories.map((s) => <option key={s} value={s}>{HR_SKILL_CATEGORY_LABELS[s]}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Contract ends on" help="Leave empty for no end date." error={errors.contractEndsOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={form.contractEndsOn} onChange={(e) => set({ contractEndsOn: e.target.value })} />}</HrField>
        {kind === "CONFIRMATION" && <HrField label="Day of confirmation" error={errors.confirmedOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={form.confirmedOn} onChange={(e) => set({ confirmedOn: e.target.value })} />}</HrField>}
      </div>
      <HrField label="Letter text" required error={errors.body} help="Values in {{double braces}} are filled in for you.">{(p) => <Textarea {...p} rows={10} maxLength={12000} value={form.body} onChange={(e) => set({ body: e.target.value })} />}</HrField>
      {hrStaffLetterUsesPay(form.body) && !payHidden && <PayEditor pay={form.pay ?? EMPTY_PAY} onChange={(pay) => set({ pay })} error={Object.entries(errors).find(([k]) => k.startsWith("pay"))?.[1]} />}
      {hrStaffLetterUsesPay(form.body) && payHidden && <p className="text-sm text-muted-foreground">This letter holds pay. You need the right to see pay to save it.</p>}
    </>
  );
}

function NewLetter({ subject, id, list, onCancel, onDone }: Readonly<{ subject: HrJoiningSubject; id: string; list: HrStaffLetterList; onCancel: () => void; onDone: (letter: HrStaffLetterView) => Promise<unknown> }>) {
  const { kinds, templates, suggested } = list.options;
  const bodyFor = (kind: HrStaffLetterKind) => templates.find((t) => t.kind === kind)?.body ?? "";
  const [kind, setKind] = useState<HrStaffLetterKind>(kinds[0] ?? "APPOINTMENT");
  const [templateId, setTemplateId] = useState(() => templates.find((t) => t.kind === kinds[0])?.id ?? "");
  const [form, setForm] = useState<LetterForm>(() => ({
    personName: suggested.personName,
    body: bodyFor(kinds[0] ?? "APPOINTMENT"),
    letterDate: today(),
    skillCategory: suggested.skillCategory,
    contractEndsOn: suggested.contractEndsOn ?? "",
    confirmedOn: suggested.confirmedOn ?? "",
    pay: suggested.pay
  }));
  // The text typed for each kind, so that changing the kind and back loses nothing.
  const [texts, setTexts] = useState<Partial<Record<HrStaffLetterKind, string>>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrStaffLetterView>("The letter could not be saved. Try again.");
  const set = (patch: Partial<LetterForm>) => setForm((now) => ({ ...now, ...patch }));
  const submit = () => {
    const parsed = hrStaffLetterCreateSchema.safeParse({ kind, ...payload(form) });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (parsed.success) write.run(() => hrJoiningApi.createLetter(subject, id, parsed.data), onDone);
  };
  return (
    <form
      noValidate
      aria-label="New letter"
      className="grid min-w-0 gap-3 rounded-lg border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <HrField label="Kind of letter">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={kind} onChange={(e) => {
              const next = e.target.value as HrStaffLetterKind;
              setTexts({ ...texts, [kind]: form.body });
              setKind(next);
              setTemplateId(templates.find((t) => t.kind === next)?.id ?? "");
              set({ body: texts[next] ?? bodyFor(next) });
            }}>
              {kinds.map((k) => <option key={k} value={k}>{HR_STAFF_LETTER_KIND_LABELS[k]}</option>)}
            </select>
          )}
        </HrField>
        <HrField label="Template" help="Use its text replaces what is in the box.">
          {(p) => (
            <div className="flex min-w-0 gap-2">
              <select {...p} className={HR_SELECT_CLASS} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                {templates.filter((t) => t.kind === kind).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <Button type="button" variant="outline" className="min-h-[44px] shrink-0" onClick={() => set({ body: templates.find((t) => t.id === templateId)?.body ?? form.body })}>Use its text</Button>
            </div>
          )}
        </HrField>
      </div>
      <LetterFields kind={kind} form={form} set={set} errors={errors} payHidden={!list.can.seePay} />
      <HrProblem text={write.problem} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-[44px]" disabled={write.pending || (!list.can.seePay && hrStaffLetterUsesPay(form.body))}>{write.pending ? "Saving..." : "Save draft"}</Button>
        <Button type="button" variant="ghost" className="min-h-[44px]" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

interface LetterProps {
  letterId: string;
  refresh: () => Promise<unknown>;
  onClose: () => void;
  onOpen: (letterId: string) => void;
}

function Letter(props: Readonly<LetterProps>) {
  const q = useQuery({
    queryKey: letterKey(props.letterId),
    queryFn: () => hrJoiningApi.letter(props.letterId),
    retry: false,
    refetchOnWindowFocus: false,
    // The copy is filed just after issuing, so look again a few times until it is there.
    refetchInterval: ({ state }) => (state.data?.status === "ISSUED" && !state.data.filed && state.dataUpdateCount < 5 ? 2000 : false)
  });
  return (
    <Load q={q} fallback="The letter could not be loaded.">
      {(letter) => <LetterView key={letter.seen} letter={letter} reload={() => q.refetch()} {...props} />}
    </Load>
  );
}

function LetterView({ letter, reload, refresh, onClose, onOpen }: Readonly<LetterProps & { letter: HrStaffLetterView; reload: () => Promise<unknown> }>) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [ask, setAsk] = useState<"issue" | "remove" | null>(null);
  const [form, setForm] = useState<LetterForm>(() => ({
    personName: letter.personName,
    body: letter.body ?? "",
    letterDate: letter.letterDate,
    skillCategory: letter.skillCategory,
    contractEndsOn: letter.contractEndsOn ?? "",
    confirmedOn: letter.confirmedOn ?? "",
    pay: letter.pay
  }));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrStaffLetterView | void>("That did not go through. Try again.");
  const set = (patch: Partial<LetterForm>) => setForm((now) => ({ ...now, ...patch }));
  const save = async (next: HrStaffLetterView | void) => {
    if (next) qc.setQueryData(letterKey(next.id), next);
    await refresh();
  };
  const submit = () => {
    const parsed = hrStaffLetterUpdateSchema.safeParse({ seen: letter.seen, ...payload(form) });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (parsed.success) write.run(() => hrJoiningApi.updateLetter(letter.id, parsed.data), (next) => { setEditing(false); runInBackground(save(next)); });
  };
  const openRevision = (next: HrStaffLetterView | void) => {
    if (next) onOpen(next.id);
    runInBackground(save(next));
  };
  const confirm = () => {
    setAsk(null);
    if (ask === "issue") write.run(() => hrJoiningApi.issueLetter(letter.id, letter.seen), (next) => { toast.success("Letter issued."); runInBackground(save(next)); });
    else write.run(() => hrJoiningApi.removeLetter(letter.id, letter.seen), () => { onClose(); runInBackground(refresh()); });
  };
  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="break-words text-sm font-semibold">{`${HR_STAFF_LETTER_KIND_LABELS[letter.kind]} ${letter.code}`}</h3>
        <Button variant="ghost" className="min-h-[44px]" onClick={onClose}>Close</Button>
      </div>
      {letter.status === "ISSUED" && <p className="text-xs text-muted-foreground">{letter.filed ? "A copy is in the person's documents." : "Issued. The copy for the person's documents is still being made."}</p>}
      {letter.missing.length > 0 && (
        <p role="status" className="rounded-lg border border-warning/40 bg-warning/10 p-2 text-sm">{`Cannot be issued yet. These have no value: ${letter.missing.map((m) => HR_STAFF_LETTER_PLACEHOLDER_LABELS[m]).join(", ")}.`}</p>
      )}
      {editing ? (
        <form
          noValidate
          aria-label="Edit letter"
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <LetterFields kind={letter.kind} form={form} set={set} errors={errors} payHidden={!letter.can.seePay} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-[44px]" disabled={write.pending || (!letter.can.seePay && hrStaffLetterUsesPay(form.body))}>Save draft</Button>
            <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setEditing(false)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <>
          {letter.parts ? <HrLetterSheet company="" parts={letter.parts} pay={letter.pay ?? { currency: "INR", lines: [] }} /> : <p className="text-sm text-muted-foreground">This letter holds pay, which you may not see.</p>}
          <div className="flex flex-wrap gap-2">
            {letter.can.edit && <Button variant="outline" className="min-h-[44px]" onClick={() => setEditing(true)}>Edit</Button>}
            {letter.can.issue && <Button className="min-h-[44px]" disabled={write.pending || letter.missing.length > 0} onClick={() => setAsk("issue")}>Issue</Button>}
            {letter.can.revise && (
              <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => write.run(() => hrJoiningApi.reviseLetter(letter.id, letter.seen), openRevision)}>Revise</Button>
            )}
            {letter.can.download && <Button variant="outline" className="min-h-[44px]" disabled={write.pending} onClick={() => write.run(async () => saveBlob(await hrJoiningApi.letterPdf(letter.id), `${letter.code}.pdf`))}>Download PDF</Button>}
            {letter.can.remove && <Button variant="outline" className="min-h-[44px] text-destructive" onClick={() => setAsk("remove")}>Delete draft</Button>}
          </div>
        </>
      )}
      <HrProblem text={write.problem} onReload={write.conflict ? () => { write.clear(); runInBackground(reload()); } : undefined} />
      <HrConfirmDialog
        open={ask !== null}
        title={ask === "issue" ? "Issue this letter?" : "Delete this draft?"}
        body={ask === "issue" ? "The text and the values are fixed from then on. To change it you make a new version." : "The draft is removed."}
        action={ask === "issue" ? "Issue" : "Delete"}
        onClose={() => setAsk(null)}
        onConfirm={confirm}
      />
    </div>
  );
}
