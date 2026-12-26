/** The details typed about a candidate: add, edit and the public application share these fields and their labels. */
import { HR_RESUME_ACCEPT } from "@timesheet/shared";
import { resumeProblem, type PersonDraft } from "../../lib/hr-hiring";
import { HrField } from "../people/hr-org-ui";
import { FileDropzone } from "../ui/file-dropzone";
import { Input } from "../ui/input";

export function HrPersonFields({
  value,
  errors,
  onChange,
  phoneRequired = false,
  autoComplete = false
}: Readonly<{ value: PersonDraft; errors: Record<string, string>; onChange: (patch: Partial<PersonDraft>) => void; phoneRequired?: boolean; autoComplete?: boolean }>) {
  const auto = (token: string) => (autoComplete ? token : "off");
  return (
    <>
      <HrField label="Full name" required error={errors.name}>{(p) => <Input {...p} className="min-h-[44px]" autoComplete={auto("name")} maxLength={120} value={value.name} onChange={(e) => onChange({ name: e.target.value })} />}</HrField>
      <HrField label="Email" required error={errors.email}>{(p) => <Input {...p} className="min-h-[44px]" type="email" autoComplete={auto("email")} maxLength={254} value={value.email} onChange={(e) => onChange({ email: e.target.value })} />}</HrField>
      <HrField label="Phone" required={phoneRequired} error={errors.phone}>{(p) => <Input {...p} className="min-h-[44px]" type="tel" autoComplete={auto("tel")} maxLength={30} value={value.phone} onChange={(e) => onChange({ phone: e.target.value })} />}</HrField>
      <HrField label="Current company" error={errors.currentCompany}>{(p) => <Input {...p} className="min-h-[44px]" autoComplete={auto("organization")} maxLength={120} value={value.currentCompany} onChange={(e) => onChange({ currentCompany: e.target.value })} />}</HrField>
      <HrField label="Current title" error={errors.currentTitle}>{(p) => <Input {...p} className="min-h-[44px]" autoComplete={auto("organization-title")} maxLength={120} value={value.currentTitle} onChange={(e) => onChange({ currentTitle: e.target.value })} />}</HrField>
      <HrField label="Total experience (years)" error={errors.experienceYears}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" maxLength={4} value={value.experienceYears} onChange={(e) => onChange({ experienceYears: e.target.value })} />}</HrField>
      <HrField label="Notice period (days)" error={errors.noticeDays} help="0 if you can start at once.">{(p) => <Input {...p} className="min-h-[44px]" inputMode="numeric" maxLength={3} value={value.noticeDays} onChange={(e) => onChange({ noticeDays: e.target.value })} />}</HrField>
      <HrField label="Location" error={errors.location}>{(p) => <Input {...p} className="min-h-[44px]" autoComplete={auto("address-level2")} maxLength={120} value={value.location} onChange={(e) => onChange({ location: e.target.value })} />}</HrField>
    </>
  );
}

/** One PDF or Word file, checked for type and size as soon as it is chosen. */
export function HrResumeInput({
  label = "Résumé",
  required = false,
  file,
  error,
  onPick
}: Readonly<{ label?: string; required?: boolean; file: File | null; error?: string; onPick: (file: File | null, problem: string | null) => void }>) {
  return (
    <HrField label={label} required={required} error={error}>
      {(p) => (
        <FileDropzone
          {...p}
          files={file ? [file] : []}
          maxFiles={1}
          pickerAccept={HR_RESUME_ACCEPT}
          hint="PDF or Word, up to 5 MB"
          onChange={([picked]) => {
            const problem = picked ? resumeProblem(picked) : null;
            onPick(problem || !picked ? null : picked, problem);
          }}
        />
      )}
    </HrField>
  );
}
