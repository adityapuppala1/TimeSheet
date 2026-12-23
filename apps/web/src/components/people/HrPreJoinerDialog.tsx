/**
 * Add or edit a joiner (a pre-joiner, phase 4b). Full-screen sheet below md. Client checks run the shared create
 * schema, so the limits and fixed messages match the API's. State resets on close (the form is keyed per open).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type MutableRefObject } from "react";
import { hrPreJoinerCreateSchema, type HrPreJoinerInput, type HrPreJoinerView } from "@timesheet/shared";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../lib/employment-type";
import { emptyPreJoinerDraft, preJoinerBody, preJoinerServerMessage, type PreJoinerDraft } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrPoliciesApi, hrPreJoinersApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { FORM_DIALOG_CLASS, FORM_FIELD_FULL, FormSection, RequiredMark } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";
import { PersonPicker, type PickedPerson } from "./PersonPicker";

export interface HrPreJoinerDialogProps {
  open: boolean;
  /** null = create. */
  preJoiner: HrPreJoinerView | null;
  onClose: () => void;
  onSaved?: (view: HrPreJoinerView) => void;
}

const selectClass = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

const draftOf = (p: HrPreJoinerView | null): PreJoinerDraft =>
  p
    ? {
        name: p.name, personalEmail: p.personalEmail ?? "", phone: p.phone ?? "", plannedJoinDate: p.plannedJoinDate, designation: p.designation ?? "",
        department: p.department ?? "", managerId: p.manager?.id ?? "", siteId: p.site?.id ?? "", employmentType: p.employmentType ?? ""
      }
    : emptyPreJoinerDraft();

export function HrPreJoinerDialog({ open, preJoiner, onClose, onSaved }: Readonly<HrPreJoinerDialogProps>) {
  // True while a save is in flight: Escape and the overlay stay put until it settles.
  const sendingRef = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sendingRef.current && onClose()}>
      <DialogContent className={FORM_DIALOG_CLASS}>
        {open && <JoinerForm key={preJoiner?.id ?? "new"} preJoiner={preJoiner} onClose={onClose} onSaved={onSaved} sendingRef={sendingRef} />}
      </DialogContent>
    </Dialog>
  );
}

function JoinerForm({ preJoiner, onClose, onSaved, sendingRef }: Readonly<{ preJoiner: HrPreJoinerView | null; onClose: () => void; onSaved?: (v: HrPreJoinerView) => void; sendingRef: MutableRefObject<boolean> }>) {
  const qc = useQueryClient();
  const base = useId();
  const [d, setD] = useState<PreJoinerDraft>(() => draftOf(preJoiner));
  const [manager, setManager] = useState<PickedPerson | null>(() => (preJoiner?.manager ? { id: preJoiner.manager.id, name: preJoiner.manager.name } : null));
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sites = useQuery({ queryKey: ["hr", "policies", "scope-options"], queryFn: hrPoliciesApi.scopeOptions, retry: false });
  const set = <K extends keyof PreJoinerDraft>(k: K, v: PreJoinerDraft[K]) => setD((p) => ({ ...p, [k]: v }));

  const submit = async () => {
    if (sendingRef.current) return;
    const parsed = hrPreJoinerCreateSchema.safeParse(preJoinerBody(d));
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Check the form and try again.");
      return;
    }
    const body: HrPreJoinerInput = parsed.data;
    setProblem(null);
    setSending(true);
    sendingRef.current = true;
    try {
      const view = preJoiner ? await hrPreJoinersApi.update(preJoiner.id, body) : await hrPreJoinersApi.create(body);
      toast.success(preJoiner ? "Joiner saved." : "Joiner added.");
      await qc.invalidateQueries({ queryKey: ["hr", "pre-joiners"] });
      onSaved?.(view);
      onClose();
    } catch (err) {
      setProblem(preJoinerServerMessage(err, "Could not save. Try again."));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const text = (id: keyof PreJoinerDraft, label: string, extra: { type?: string; help?: string; required?: boolean; max?: number; full?: boolean; inputMode?: "tel" | "email" } = {}) => (
    <div className={`grid min-w-0 gap-1.5 ${extra.full ? FORM_FIELD_FULL : ""}`}>
      <Label htmlFor={`${base}-${id}`}>
        {label}
        {extra.required && <RequiredMark />}
      </Label>
      <Input id={`${base}-${id}`} type={extra.type ?? "text"} inputMode={extra.inputMode} required={extra.required} aria-required={extra.required ? "true" : undefined} aria-describedby={extra.help ? `${base}-${id}-help` : undefined} maxLength={extra.max} value={d[id]} onChange={(e) => set(id, e.target.value)} />
      {extra.help && (
        <p id={`${base}-${id}-help`} className="text-xs text-muted-foreground">
          {extra.help}
        </p>
      )}
    </div>
  );

  return (
    <>
      <DialogHeader className="border-b border-border pb-3">
        <DialogTitle>{preJoiner ? "Edit joiner" : "Add joiner"}</DialogTitle>
        <DialogDescription>They don't get a login or take a seat until you convert them.</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <FormSection title="Person">
          {text("name", "Name", { required: true, max: 120 })}
          {text("plannedJoinDate", "Planned join date", { type: "date", required: true })}
          {text("personalEmail", "Personal email", { type: "email", inputMode: "email", max: 254, help: "Used only by HR to contact them before they join." })}
          {text("phone", "Phone", { type: "tel", inputMode: "tel", max: 20 })}
        </FormSection>
        <FormSection title="Role">
          {text("designation", "Designation", { max: 120 })}
          {text("department", "Department", { max: 80 })}
          <PersonPicker label="Manager" value={manager} onChange={(p) => { setManager(p); set("managerId", p?.id ?? ""); }} />
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-site`}>Site</Label>
          <select id={`${base}-site`} className={selectClass} value={d.siteId} disabled={sites.isError} onChange={(e) => set("siteId", e.target.value)}>
            <option value="">No site</option>
            {d.siteId !== "" && !(sites.data?.sites ?? []).some((s) => s.id === d.siteId) && <option value={d.siteId}>Current site</option>}
            {(sites.data?.sites ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          {sites.isError && <p className="text-xs text-muted-foreground">Sites could not load, so the site stays as it is.</p>}
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-type`}>Employment type</Label>
          <select id={`${base}-type`} className={selectClass} value={d.employmentType} onChange={(e) => set("employmentType", e.target.value)}>
            <option value="">Not set</option>
            {EMPLOYMENT_TYPE_OPTIONS.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </div>
        </FormSection>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {sending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
