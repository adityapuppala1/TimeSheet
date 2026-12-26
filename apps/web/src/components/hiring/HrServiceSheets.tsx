/** The forms of HrServiceCard: what was done by hand, the consent before a check, its result, and a file. */
import { useId, useState } from "react";
import {
  hrBackgroundCheckTypes,
  HR_BACKGROUND_CHECK_TYPE_LABELS,
  hrCheckFinishSchema,
  hrCheckResults,
  HR_CHECK_RESULT_LABELS,
  hrCheckStartSchema,
  hrConsentWays,
  HR_CONSENT_WAY_LABELS,
  hrPostingStartSchema,
  hrSignatureStartSchema,
  type HrBackgroundCheckType,
  type HrServiceItem,
  type HrServiceKind,
  type HrServicePanel
} from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { localToday } from "../../lib/hr-training";
import { hrServicesApi } from "../../services/hr-services-api";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { FileField } from "../support/support-ui";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

const SCHEMAS = { JOB_BOARD: hrPostingStartSchema, BACKGROUND_CHECK: hrCheckStartSchema, E_SIGNATURE: hrSignatureStartSchema } as const;
const TEXT: Record<HrServiceKind, { title: string; description: string; name: string; nameHelp?: string; day: string }> = {
  JOB_BOARD: { title: "Record a posting", description: "Where you posted the job yourself.", name: "Job board", day: "Online since" },
  BACKGROUND_CHECK: { title: "Background check", description: "Nothing may be asked about a person before they agreed.", name: "Who does the check", day: "Asked on" },
  E_SIGNATURE: { title: "Record a letter", description: "You sent the letter yourself. Upload it here when it comes back signed.", name: "How it went out", nameHelp: "For example: on paper, or by email.", day: "Sent on" }
};
const FIX = "Check the marked fields.";
type Saved = (next: HrServicePanel) => void;

export function HrServiceStartSheet({ kind, id, by, service, onClose, onSaved }: Readonly<{ kind: HrServiceKind; id: string; by: "HAND" | "SERVICE"; service: string | null; onClose: () => void; onSaved: Saved }>) {
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [openedOn, setOpenedOn] = useState(localToday);
  const [checks, setChecks] = useState<HrBackgroundCheckType[]>(["IDENTITY", "ADDRESS", "EDUCATION", "EMPLOYMENT"]);
  const [agreed, setAgreed] = useState(false);
  const [consentHow, setConsentHow] = useState("");
  const [consentOn, setConsentOn] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrServicePanel>();
  const text = TEXT[kind];
  const hand = by === "HAND";
  const check = kind === "BACKGROUND_CHECK";
  const submit = () => {
    const parsed = SCHEMAS[kind].safeParse({ by, ...(hand ? { title, openedOn } : {}), ...(kind === "JOB_BOARD" ? { url } : {}), ...(check ? { checks, agreed, consentHow, consentOn } : {}) });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem(FIX);
    write.run(() => hrServicesApi.start(kind, id, parsed.data), onSaved);
  };
  return (
    <HrSheetForm title={text.title} description={text.description} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action={hand ? "Save" : "Send the request"}>
      {!hand && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">{`The person's name, their email and the checks you choose go to: ${service ?? "the service"}. Nothing else is sent.`}</p>}
      {hand && <HrField label={text.name} required error={errors.title} help={text.nameHelp}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />}</HrField>}
      {hand && <HrField label={text.day} required error={errors.openedOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" max={localToday()} value={openedOn} onChange={(e) => setOpenedOn(e.target.value)} />}</HrField>}
      {kind === "JOB_BOARD" && <HrField label="Link to the posting" error={errors.url} help="Optional.">{(p) => <Input {...p} type="url" className="min-h-[44px]" maxLength={1000} placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />}</HrField>}
      {check && (
        <>
          <fieldset className="grid min-w-0 gap-1">
            <legend className="text-sm font-medium">What to check</legend>
            {hrBackgroundCheckTypes.map((type) => (
              <Tick key={type} checked={checks.includes(type)} onChange={(on) => setChecks(hrBackgroundCheckTypes.filter((t) => (t === type ? on : checks.includes(t))))}>{HR_BACKGROUND_CHECK_TYPE_LABELS[type]}</Tick>
            ))}
            {errors.checks && <p role="alert" className="text-sm text-destructive">{errors.checks}</p>}
          </fieldset>
          <HrField label="How they agreed" required error={errors.consentHow}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={consentHow} onChange={(e) => setConsentHow(e.target.value)}>
                <option value="">Choose</option>
                {hrConsentWays.map((w) => <option key={w} value={w}>{HR_CONSENT_WAY_LABELS[w]}</option>)}
              </select>
            )}
          </HrField>
          <HrField label="Agreed on" required error={errors.consentOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" max={localToday()} value={consentOn} onChange={(e) => setConsentOn(e.target.value)} />}</HrField>
          <Tick checked={agreed} onChange={setAgreed}>The person agreed to these checks, and I can show it.</Tick>
          {errors.agreed && <p role="alert" className="text-sm text-destructive">{errors.agreed}</p>}
        </>
      )}
    </HrSheetForm>
  );
}

function Tick({ checked, onChange, children }: Readonly<{ checked: boolean; onChange: (on: boolean) => void; children: string }>) {
  const id = useId();
  return (
    <label htmlFor={id} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-3 text-sm">
      <Checkbox id={id} checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      <span className="min-w-0 break-words">{children}</span>
    </label>
  );
}

export function HrServiceFinishSheet({ item, onClose, onSaved }: Readonly<{ item: HrServiceItem; onClose: () => void; onSaved: Saved }>) {
  const [result, setResult] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrServicePanel>();
  const submit = () => {
    const parsed = hrCheckFinishSchema.safeParse({ version: item.version, result, note });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem(FIX);
    write.run(() => hrServicesApi.finish(item.id, parsed.data), onSaved);
  };
  return (
    <HrSheetForm title="Record the result" description={item.title} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Result" required error={errors.result}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={result} onChange={(e) => setResult(e.target.value)}>
            <option value="">Choose</option>
            {hrCheckResults.map((r) => <option key={r} value={r}>{HR_CHECK_RESULT_LABELS[r]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Note" error={errors.note} help="Stored encrypted. Only what is needed for the decision.">{(p) => <Textarea {...p} rows={4} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
      <p className="text-xs text-muted-foreground">Nothing happens by itself: what to do about it is your decision. You can upload the report next.</p>
    </HrSheetForm>
  );
}

export function HrServiceFileSheet({ item, title, onClose, onSaved }: Readonly<{ item: HrServiceItem; title: string; onClose: () => void; onSaved: Saved }>) {
  const [files, setFiles] = useState<File[]>([]);
  const write = useHrWrite<HrServicePanel>("The file was not saved. Try again.");
  const submit = () => {
    const file = files[0];
    if (!file) return write.setProblem("Choose the file first.");
    write.run(() => hrServicesApi.upload(item.kind, item.id, item.version, file), onSaved);
  };
  return (
    <HrSheetForm title={title} description={item.title} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Upload">
      <FileField files={files} onChange={setFiles} max={1} />
      <p className="text-xs text-muted-foreground">{item.file ? "The new file takes the place of the one that is there." : "Stored encrypted. Every opening is on record."}</p>
    </HrSheetForm>
  );
}
