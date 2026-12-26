/**
 * One group of the joiner's details. Only what was typed is sent. A sealed value (ID numbers, birth date, legal name,
 * bank) comes back masked, so its box starts empty; the account number is typed twice.
 */
import { useState } from "react";
import {
  HR_JOINER_FIELD_LABELS,
  HR_JOINER_SEALED_FIELDS,
  hrBloodGroups,
  hrJoinerDetailsSchema,
  hrMaritalStatuses,
  type HrAddress,
  type HrBankDetails,
  type HrEmergencyContact,
  type HrJoinerDetailsInput,
  type HrJoinerField,
  type HrJoinerFieldGroup,
  type HrJoinerSealedField
} from "@timesheet/shared";
import { fieldErrors } from "../../../lib/hr-organisation";
import { joiningLinkApi } from "../../../services/joining-link-api";
import { HrField, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { useHrWrite } from "../use-hr-write";
import type { PortalProps } from "./portal-props";

type Draft = Partial<Record<HrJoinerField, unknown>> & { accountAgain?: string };
type Errors = Record<string, string>;

const EMPTY_ADDRESS = { line1: "", line2: "", city: "", state: "", postalCode: "", country: "" };
const EMPTY_CONTACT: HrEmergencyContact = { name: "", relationship: "", phone: "" };
const EMPTY_BANK: HrBankDetails = { accountNumber: "", ifsc: "", bankName: "", accountHolderName: "" };
const ADDRESS_PARTS: ReadonlyArray<[keyof HrAddress, string]> = [["line1", "Address line 1"], ["line2", "Address line 2"], ["city", "City"], ["state", "State"], ["postalCode", "Postal code"], ["country", "Country"]];
const BANK_PARTS: ReadonlyArray<[keyof HrBankDetails, string]> = [["accountNumber", "Account number"], ["ifsc", "IFSC code"], ["bankName", "Bank name"], ["accountHolderName", "Name on the account"]];
const MARITAL_LABEL = { SINGLE: "Single", MARRIED: "Married", SEPARATED: "Separated", DIVORCED: "Divorced", WIDOWED: "Widowed" } as const;
const sealed = (field: HrJoinerField): field is HrJoinerSealedField => (HR_JOINER_SEALED_FIELDS as readonly string[]).includes(field);
const blank = (value: unknown): boolean => value === "" || value === null || (typeof value === "object" && value !== null && Object.values(value).every(blank));

/** What the form holds, turned into what the server takes: an emptied value clears, an untouched one is left out. */
export function detailsPayload(draft: Draft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(draft)) {
    if (field === "accountAgain") continue;
    if (field === "emergencyContacts") out[field] = (value as HrEmergencyContact[]).filter((c) => !blank(c));
    else if (sealed(field as HrJoinerField) && blank(value)) continue;
    else out[field] = blank(value) ? null : value;
  }
  return out;
}

export function DetailsStep({ token, data, set, group }: Readonly<PortalProps & { group: HrJoinerFieldGroup }>) {
  const [draft, setDraft] = useState<Draft>({});
  const [errors, setErrors] = useState<Errors>({});
  const [saved, setSaved] = useState(false);
  const send = useHrWrite();
  const fields = data.fields.filter((f) => f.group === group);
  const change = (field: keyof Draft, value: unknown) => {
    setSaved(false);
    setDraft((now) => ({ ...now, [field]: value }));
  };
  const submit = () => {
    send.clear();
    setSaved(false);
    const payload = detailsPayload(draft);
    if (Object.keys(payload).length === 0) {
      setErrors({});
      return send.setProblem("Change something first.");
    }
    const parsed = hrJoinerDetailsSchema.safeParse(payload);
    const found: Errors = parsed.success ? {} : fieldErrors(parsed.error.issues);
    const bank = payload.bank as HrBankDetails | undefined;
    if (bank && bank.accountNumber !== (draft.accountAgain ?? "")) found.accountAgain = "The two account numbers are not the same.";
    setErrors(found);
    if (!parsed.success || Object.keys(found).length > 0) return;
    send.run(async () => set(await joiningLinkApi.saveDetails(token, parsed.data as Partial<HrJoinerDetailsInput>)), () => {
      setDraft({});
      setSaved(true);
    });
  };
  return (
    <form
      noValidate
      autoComplete="off"
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {fields.map((f) => (
        <Field key={f.key} field={f.key} required={f.required} data={data} draft={draft} change={change} errors={errors} />
      ))}
      {send.problem && <p role="alert" className="text-sm text-destructive">{send.problem}</p>}
      {saved && <p role="status" className="text-sm text-success">Saved.</p>}
      <Button type="submit" className="min-h-[44px] justify-self-start" disabled={send.pending}>{send.pending ? "Saving..." : "Save"}</Button>
    </form>
  );
}

interface FieldProps {
  field: HrJoinerField;
  required: boolean;
  data: PortalProps["data"];
  draft: Draft;
  change: (field: keyof Draft, value: unknown) => void;
  errors: Errors;
}

function onFile(data: PortalProps["data"], field: HrJoinerSealedField): string {
  const masked = data.details.masked[field];
  return masked ? `On file: ${masked}. Type here only to change it.` : "";
}

function Field(props: Readonly<FieldProps>) {
  const { field } = props;
  if (field === "currentAddress" || field === "permanentAddress") return <AddressField {...props} field={field} />;
  if (field === "emergencyContacts") return <ContactsField {...props} />;
  if (field === "bank") return <BankField {...props} />;
  if (field === "maritalStatus" || field === "bloodGroup") return <ChoiceField {...props} field={field} />;
  return <TextField {...props} />;
}

function TextField({ field, required, data, draft, change, errors }: Readonly<FieldProps>) {
  const help = sealed(field) ? onFile(data, field) : "";
  const stored = sealed(field) ? "" : String((data.details.open as Record<string, unknown>)[field] ?? "");
  return (
    <HrField label={HR_JOINER_FIELD_LABELS[field]} required={required} error={errors[field]} help={help || undefined}>
      {(p) => <Input {...p} type={field === "dateOfBirth" ? "date" : "text"} inputMode={field === "aadhaarLast4" || field === "uan" || field === "esiNumber" ? "numeric" : undefined} autoComplete="off" className="min-h-[44px]" value={String(draft[field] ?? stored)} onChange={(e) => change(field, e.target.value)} />}
    </HrField>
  );
}

function ChoiceField({ field, required, data, draft, change, errors }: Readonly<FieldProps & { field: "maritalStatus" | "bloodGroup" }>) {
  const options = field === "maritalStatus" ? hrMaritalStatuses.map((v) => [v, MARITAL_LABEL[v]]) : hrBloodGroups.map((v) => [v, v]);
  return (
    <HrField label={HR_JOINER_FIELD_LABELS[field]} required={required} error={errors[field]}>
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} value={String(draft[field] ?? data.details.open[field] ?? "")} onChange={(e) => change(field, e.target.value)}>
          <option value="">Choose</option>
          {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      )}
    </HrField>
  );
}

function AddressField({ field, required, data, draft, change, errors }: Readonly<FieldProps & { field: "currentAddress" | "permanentAddress" }>) {
  const value = { ...EMPTY_ADDRESS, ...data.details.open[field], ...(draft[field] as object | undefined) } as Record<keyof HrAddress, string | null>;
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="pb-1 text-sm font-semibold">{`${HR_JOINER_FIELD_LABELS[field]}${required ? " (needed)" : ""}`}</legend>
      {errors[field] && <p role="alert" className="text-sm text-destructive">{errors[field]}</p>}
      {ADDRESS_PARTS.map(([part, label]) => (
        <HrField key={part} label={label} error={errors[`${field}.${part}`]}>
          {(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" value={value[part] ?? ""} onChange={(e) => change(field, { ...value, [part]: e.target.value })} />}
        </HrField>
      ))}
    </fieldset>
  );
}

function ContactsField({ required, data, draft, change, errors }: Readonly<FieldProps>) {
  const stored = data.details.open.emergencyContacts;
  const rows = (draft.emergencyContacts as HrEmergencyContact[] | undefined) ?? (stored.length > 0 ? stored : [EMPTY_CONTACT]);
  const edit = (at: number, patch: Partial<HrEmergencyContact>) => change("emergencyContacts", rows.map((r, i) => (i === at ? { ...r, ...patch } : r)));
  return (
    <div className="grid min-w-0 gap-3">
      {errors.emergencyContacts && <p role="alert" className="text-sm text-destructive">{errors.emergencyContacts}</p>}
      {rows.map((row, at) => (
        <fieldset key={at} className="grid min-w-0 gap-2">
          <legend className="pb-1 text-sm font-semibold">{`Contact ${at + 1}${required && at === 0 ? " (needed)" : ""}`}</legend>
          <HrField label="Name" error={errors[`emergencyContacts.${at}.name`]}>{(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" value={row.name} onChange={(e) => edit(at, { name: e.target.value })} />}</HrField>
          <HrField label="Relationship" error={errors[`emergencyContacts.${at}.relationship`]}>{(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" value={row.relationship} onChange={(e) => edit(at, { relationship: e.target.value })} />}</HrField>
          <HrField label="Phone" error={errors[`emergencyContacts.${at}.phone`]}>{(p) => <Input {...p} type="tel" className="min-h-[44px]" autoComplete="off" value={row.phone} onChange={(e) => edit(at, { phone: e.target.value })} />}</HrField>
          {rows.length > 1 && <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" aria-label={`Remove contact ${at + 1}`} onClick={() => change("emergencyContacts", rows.filter((_, i) => i !== at))}>Remove</Button>}
        </fieldset>
      ))}
      {rows.length < 3 && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => change("emergencyContacts", [...rows, EMPTY_CONTACT])}>Add another contact</Button>}
    </div>
  );
}

function BankField({ required, data, draft, change, errors }: Readonly<FieldProps>) {
  const value = { ...EMPTY_BANK, ...(draft.bank as object | undefined) };
  const help = onFile(data, "bank");
  return (
    <fieldset className="grid min-w-0 gap-2">
      <legend className="pb-1 text-sm font-semibold">{`Bank account${required ? " (needed)" : ""}`}</legend>
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
      {errors.bank && <p role="alert" className="text-sm text-destructive">{errors.bank}</p>}
      {BANK_PARTS.map(([part, label]) => (
        <HrField key={part} label={label} error={errors[`bank.${part}`]}>
          {(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" inputMode={part === "accountNumber" ? "numeric" : undefined} value={value[part]} onChange={(e) => change("bank", { ...value, [part]: e.target.value })} />}
        </HrField>
      ))}
      <HrField label="Type the account number again" error={errors.accountAgain}>
        {(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" inputMode="numeric" value={draft.accountAgain ?? ""} onPaste={(e) => e.preventDefault()} onChange={(e) => change("accountAgain", e.target.value)} />}
      </HrField>
    </fieldset>
  );
}
