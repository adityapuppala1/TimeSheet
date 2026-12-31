/**
 * The three HR profile tabs, shared by My HR profile (mode "self") and the person page (mode "hr", Task 8).
 * Low-risk fields save directly; sensitive fields open the request dialog. What may be edited, requested or
 * shown comes from view.can (the server decides). Only HR on someone else's record may set the notice period,
 * so a form never carries `noticePeriodDays` unless view.can.editNoticePeriod.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import {
  HR_EMERGENCY_CONTACTS_MAX,
  hrBloodGroups,
  hrMaritalStatuses,
  hrProfileUpdateSchema,
  type HrAddress,
  type HrEmergencyContact,
  type HrProfileSensitiveField,
  type HrProfileUpdate,
  type HrProfileView
} from "@timesheet/shared";
import { HR_PROFILE_TABS, addressOrNull, pendingByTab, profileUpdateDiff } from "../../lib/hr-profile";
import { usePhoneFrame } from "../../lib/phone-look";
import { PhoneEditSheet } from "../phone/people/PhoneEditSheet";
import { PhoneFacts } from "../phone/people/PhoneFacts";
import { contactFacts, formatAddress, personalFacts } from "../phone/people/record-facts";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrProfileApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Tabs, TabsContent, TabsTrigger } from "../ui/tabs";
import { HrTabsList } from "./ui";
import { toast } from "../ui/toaster";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HrDocumentsTab } from "./HrDocumentsTab";
import { HrPoliciesTab } from "./HrPoliciesTab";
import { HrProfileChangeDialog } from "./HrProfileChangeDialog";
import { HrSensitiveFieldRow } from "./HrSensitiveFieldRow";
import { NONE, holdsEdits, profileSeed, stripRid, useProfileForm, withRid } from "./use-profile-form";

export interface HrProfileTabsProps {
  userId: "me" | string;
  view: HrProfileView;
  mode: "self" | "hr";
  /** Extra tabs after the HR ones (My profile: Team and Account). Rendered as given; they change no HR rule. */
  extraTabs?: ReadonlyArray<{ id: string; label: string; content: ReactNode }>;
}

const selectClass = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

function LabeledInput({ label, value, onChange, type = "text", autoComplete }: Readonly<{ label: string; value: string; onChange: (v: string) => void; type?: string; autoComplete?: string }>) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type={type} className="min-h-[44px]" value={value} autoComplete={autoComplete ?? "off"} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function ReadOnly({ label, value, note }: Readonly<{ label: string; value: string; note?: string }>) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-muted/30 p-3 transition-colors hover:border-primary/30">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-0.5 break-words text-sm">{value}</p>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

function TextOrRead({ editable, label, value, shown, onChange, type, autoComplete }: Readonly<{ editable: boolean; label: string; value: string; shown: string | null; onChange: (v: string) => void; type?: string; autoComplete?: string }>) {
  if (!editable) return <ReadOnly label={label} value={shown ?? "Not added"} />;
  return <LabeledInput label={label} type={type} value={value} onChange={onChange} autoComplete={autoComplete} />;
}

const titleCase = (v: string) => v.charAt(0) + v.slice(1).toLowerCase();
/** Blood groups (A+, AB-) stay as written; marital statuses read "Married". */
const choiceLabel = (v: string) => (v.length <= 3 ? v : titleCase(v));

function ChoiceOrRead({ editable, id, label, value, shown, options, onChange }: Readonly<{ editable: boolean; id: string; label: string; value: string; shown: string | null; options: readonly string[]; onChange: (v: string) => void }>) {
  if (!editable) return <ReadOnly label={label} value={shown ? choiceLabel(shown) : "Not added"} />;
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select id={id} className={selectClass} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value={NONE}>Not added</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {choiceLabel(o)}
          </option>
        ))}
      </select>
    </div>
  );
}

function AddressFields({ legend, value, onChange, disabled }: Readonly<{ legend: string; value: HrAddress; onChange: (a: HrAddress) => void; disabled?: boolean }>) {
  const text = (k: keyof HrAddress) => (v: string) => onChange({ ...value, [k]: v });
  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-3 sm:grid-cols-2">
      <legend className="mb-1 text-sm font-semibold">{legend}</legend>
      <div className="sm:col-span-2">
        <LabeledInput label="Address line 1" value={value.line1} onChange={text("line1")} autoComplete="off" />
      </div>
      <div className="sm:col-span-2">
        <LabeledInput label="Address line 2" value={value.line2 ?? ""} onChange={text("line2")} />
      </div>
      <LabeledInput label="City" value={value.city} onChange={text("city")} />
      <LabeledInput label="State" value={value.state ?? ""} onChange={text("state")} />
      <LabeledInput label="Postal code" value={value.postalCode ?? ""} onChange={text("postalCode")} />
      <LabeledInput label="Country" value={value.country} onChange={text("country")} />
    </fieldset>
  );
}

const Unsaved = () => (
  <p role="status" className="text-sm font-medium">
    Unsaved changes
  </p>
);

export function HrProfileTabs({ userId, view, mode, extraTabs = [] }: Readonly<HrProfileTabsProps>) {
  const qc = useQueryClient();
  const hrStatus = useHrmsStatus();
  const documentsEntitled = hrStatus?.entitled.documents === true;
  const policiesEntitled = hrStatus?.entitled.core === true;
  const [params] = useSearchParams();
  const visibleTabs: ReadonlyArray<{ id: string; label: string }> = [
    ...HR_PROFILE_TABS.filter((t) => (t.id !== "documents" || documentsEntitled) && (t.id !== "policies" || policiesEntitled)),
    ...extraTabs
  ];
  const wanted = params.get("tab");
  // ?tab= opens a tab only while that tab is shown (the entitlement may load a moment later).
  const [picked, setTab] = useState<string | null>(null);
  // A new ?tab= (the banner's Open link while already on this page) wins over an earlier click.
  useEffect(() => setTab(null), [wanted]);
  const tab = picked ?? (visibleTabs.some((t) => t.id === wanted) ? wanted! : "personal");
  const [requestField, setRequestField] = useState<HrProfileSensitiveField | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // HR reads someone's record as rows on a phone; the fields open in a sheet.
  const rows = usePhoneFrame() && mode === "hr";
  const [sheet, setSheet] = useState<"personal" | "contact" | null>(null);
  const sheetFor = (which: "personal" | "contact") => (open: boolean) => {
    // A sheet closed while saving would hide a failure, and a late success would close another one.
    if (saving) return;
    setSheet(open ? which : null);
    setProblem(null);
  };

  const { form, set, markSaved } = useProfileForm(userId, view);
  const { personalEmail, bloodGroup, maritalStatus, nationality, notice, current, permanent, contacts } = form;
  const [same, setSame] = useState(false);
  const setContacts = set("contacts");
  const held = (which: "personal" | "contact") =>
    sheet !== which && holdsEdits(which === "contact" && same ? { ...form, permanent: current } : form, profileSeed(view), which);

  const editable = view.moduleEnabled && view.can.edit;
  const requestable = view.moduleEnabled && view.can.requestChange;

  const openRequest = (field: HrProfileSensitiveField) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRequestField(field);
  };

  const save = async (form: HrProfileUpdate, which: "personal" | "contact") => {
    const diff = profileUpdateDiff(view, form);
    if (Object.keys(diff).length === 0) {
      toast.success("Nothing to save");
      setSheet(null);
      return;
    }
    const parsed = hrProfileUpdateSchema.safeParse(diff);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Check the details and try again.");
      return;
    }
    setProblem(null);
    setSaving(true);
    try {
      await hrProfileApi.update(userId, parsed.data);
      toast.success("Saved");
      markSaved(which);
      setSheet(null);
      await qc.invalidateQueries({ queryKey: ["hr", "profile"] });
    } catch (err) {
      setProblem(serverMessage(err, "Could not save. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const savePersonal = () => {
    const form: HrProfileUpdate = {
      personalEmail: personalEmail.trim() === "" ? null : personalEmail,
      bloodGroup: bloodGroup === NONE ? null : (bloodGroup as HrProfileUpdate["bloodGroup"]),
      maritalStatus: maritalStatus === NONE ? null : (maritalStatus as HrProfileUpdate["maritalStatus"]),
      nationality: nationality.trim() === "" ? null : nationality
    };
    if (view.can.editNoticePeriod) form.noticePeriodDays = notice.trim() === "" ? null : Number(notice);
    return save(form, "personal");
  };
  const saveContact = () =>
    save(
      {
        currentAddress: addressOrNull(current),
        permanentAddress: same ? addressOrNull(current) : addressOrNull(permanent),
        emergencyContacts: contacts.map(stripRid)
      },
      "contact"
    );

  const removeContact = (i: number) => setContacts((list) => list.filter((_c, j) => j !== i));
  const updateContact = (i: number, patch: Partial<HrEmergencyContact>) => setContacts((list) => list.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const row = (field: HrProfileSensitiveField) => (
    <HrSensitiveFieldRow
      key={field}
      userId={userId}
      field={field}
      masked={view.sensitive[field].masked}
      pending={view.sensitive[field].pending}
      canReveal={view.can.reveal}
      canRequest={requestable}
      onRequest={openRequest}
    />
  );
  const err = problem && (
    <p role="alert" className="text-sm text-destructive">
      {problem}
    </p>
  );
  const saveButton = (onClick: () => Promise<void>) =>
    editable && (
      <div>
        <Button type="button" className="min-h-[44px] w-full sm:w-auto" disabled={saving} onClick={() => runInBackground(onClick())}>
          {saving ? "Saving..." : "Save"}
        </Button>
      </div>
    );

  const personalFields = (
    <>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <TextOrRead editable={editable} label="Personal email" type="email" value={personalEmail} shown={view.personalEmail} onChange={set("personalEmail")} autoComplete="email" />
        <TextOrRead editable={editable} label="Nationality" value={nationality} shown={view.nationality} onChange={set("nationality")} />
        <ChoiceOrRead editable={editable} id="hr-blood" label="Blood group" value={bloodGroup} shown={view.bloodGroup} options={hrBloodGroups} onChange={set("bloodGroup")} />
        <ChoiceOrRead editable={editable} id="hr-marital" label="Marital status" value={maritalStatus} shown={view.maritalStatus} options={hrMaritalStatuses} onChange={set("maritalStatus")} />
      </div>
      {view.can.editNoticePeriod && editable ? (
        <div className="sm:max-w-xs">
          <LabeledInput label="Notice period (days)" type="number" value={notice} onChange={set("notice")} />
        </div>
      ) : (
        <ReadOnly label="Notice period" value={view.noticePeriodDays === null ? "Not set" : `${view.noticePeriodDays} days`} note="Set by HR" />
      )}
      {err}
      {saveButton(savePersonal)}
    </>
  );
  const contactFields = (
    <>
      {editable ? (
        <>
          <AddressFields legend="Current address" value={current} onChange={set("current")} />
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id="hr-same-address" checked={same} onCheckedChange={(v) => setSame(v === true)} />
            <Label htmlFor="hr-same-address">Same as current address</Label>
          </div>
          {!same && <AddressFields legend="Permanent address" value={permanent} onChange={set("permanent")} />}
          <fieldset className="grid min-w-0 gap-3">
            <legend className="mb-1 text-sm font-semibold">{`Emergency contacts (up to ${HR_EMERGENCY_CONTACTS_MAX})`}</legend>
            {contacts.length === 0 && <p className="text-sm text-muted-foreground">No emergency contacts added.</p>}
            {contacts.map((c, i) => (
              <div key={c.rid} className="grid min-w-0 gap-2 rounded-xl border border-border bg-muted/20 p-3 sm:grid-cols-3">
                <LabeledInput label="Name" value={c.name} onChange={(v) => updateContact(i, { name: v })} />
                <LabeledInput label="Relationship" value={c.relationship} onChange={(v) => updateContact(i, { relationship: v })} />
                <LabeledInput label="Phone" type="tel" value={c.phone} onChange={(v) => updateContact(i, { phone: v })} />
                <div className="sm:col-span-3">
                  <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => removeContact(i)}>
                    <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                    {`Remove contact ${i + 1}`}
                  </Button>
                </div>
              </div>
            ))}
            {contacts.length < HR_EMERGENCY_CONTACTS_MAX && (
              <div>
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setContacts((l) => [...l, withRid({ name: "", relationship: "", phone: "" })])}>
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Add a contact
                </Button>
              </div>
            )}
          </fieldset>
        </>
      ) : (
        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
          <ReadOnly label="Current address" value={formatAddress(view.currentAddress)} />
          <ReadOnly label="Permanent address" value={formatAddress(view.permanentAddress)} />
          <ReadOnly label="Emergency contacts" value={view.emergencyContacts.length === 0 ? "None added" : view.emergencyContacts.map((c) => `${c.name} (${c.relationship}), ${c.phone}`).join("; ")} />
        </div>
      )}
      <ReadOnly label="Work phone" value={view.phoneNumber ?? "Not added"} />
      {mode === "self" && extraTabs.some((t) => t.id === "account") && (
        <Link to="/app/profile?tab=account" onClick={() => setTab("account")} className="focus-ring inline-flex min-h-[44px] items-center text-sm font-medium text-primary underline-offset-4 hover:underline">
          Change it under Account
        </Link>
      )}
      {err}
      {saveButton(saveContact)}
    </>
  );

  const pendingTabs = pendingByTab(view);
  return (
    <>
      <Tabs
        value={tab}
        onValueChange={(v) => {
          setTab(v);
          setProblem(null);
        }}
        className="min-w-0"
      >
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          {visibleTabs.map((t) => {
            const pending = pendingTabs[t.id as keyof typeof pendingTabs];
            return (
              <TabsTrigger key={t.id} value={t.id} className="min-h-[44px]">
                {t.label}
                {pending ? (
                  <>
                    <span aria-hidden="true" className="ml-1.5 inline-grid h-5 min-w-5 place-items-center rounded-full bg-warning/20 px-1 text-xs font-semibold text-foreground">
                      {pending}
                    </span>
                    <span className="sr-only">{` (${pending} waiting for approval)`}</span>
                  </>
                ) : null}
              </TabsTrigger>
            );
          })}
        </HrTabsList>

        <TabsContent value="personal" className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-3 shadow-xs motion-safe:animate-fade-in sm:p-4">
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {row("legalName")}
            {row("dateOfBirth")}
          </div>
          {rows ? (
            <>
              <PhoneFacts of={personalFacts(view)} />
              {editable && (
                <div className="grid min-w-0 gap-1.5">
                  {held("personal") && <Unsaved />}
                  <PhoneEditSheet label="Edit details" open={sheet === "personal"} onOpenChange={sheetFor("personal")}>{personalFields}</PhoneEditSheet>
                </div>
              )}
            </>
          ) : personalFields}
        </TabsContent>

        <TabsContent value="contact" className="grid min-w-0 gap-4 rounded-xl border border-border bg-card p-3 shadow-xs motion-safe:animate-fade-in sm:p-4">
          {rows ? (
            <>
              <PhoneFacts of={contactFacts(view)} />
              {editable && (
                <div className="grid min-w-0 gap-1.5">
                  {held("contact") && <Unsaved />}
                  <PhoneEditSheet label="Edit contact details" open={sheet === "contact"} onOpenChange={sheetFor("contact")}>{contactFields}</PhoneEditSheet>
                </div>
              )}
            </>
          ) : contactFields}
        </TabsContent>

        <TabsContent value="bank-ids" className="grid min-w-0 gap-3 rounded-xl border border-border bg-card p-3 shadow-xs motion-safe:animate-fade-in sm:grid-cols-2 sm:p-4">
          {row("pan")}
          {row("aadhaarLast4")}
          {row("uan")}
          {row("bank")}
        </TabsContent>

        {documentsEntitled && (
          <TabsContent value="documents" className="min-w-0">
            <HrDocumentsTab key={userId} owner={{ kind: "user", userId }} mode={mode} />
          </TabsContent>
        )}

        {policiesEntitled && (
          <TabsContent value="policies" className="min-w-0">
            <HrPoliciesTab key={userId} userId={userId} mode={mode} />
          </TabsContent>
        )}
        {extraTabs.map((t) => (
          <TabsContent key={t.id} value={t.id} className="min-w-0">
            {t.content}
          </TabsContent>
        ))}
      </Tabs>

      <HrProfileChangeDialog
        userId={userId}
        field={requestField}
        onClose={() => setRequestField(null)}
        onCloseFocus={(e) => {
          const el = opener.current;
          opener.current = null;
          if (el?.isConnected) {
            e.preventDefault();
            el.focus();
          }
        }}
      />
    </>
  );
}
