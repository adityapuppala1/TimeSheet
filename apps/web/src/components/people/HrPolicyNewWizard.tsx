/**
 * New policy, in three steps (HRMS round 3, phase 3):
 *   1. Start: upload a PDF or Word (.docx) file, pick a starter template, or start blank.
 *      With a file: "Draft with AI" (the server reads the text and restructures it; nothing is stored) or
 *      "Use my file as-is" (PDF only: it becomes the first version exactly as the version upload does).
 *   2. Review: title, description and the standard sections, all editable. Sections the file did not cover are flagged.
 *   3. Who it applies to: the usual scope picker, then Save.
 * Save creates the policy, then publishes its first version: the file as-is, or the reviewed draft (rendered to a PDF on the
 * server). The AI never publishes; nothing is asked of anyone until Save. A blank draft with no text makes no version.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type MutableRefObject } from "react";
import {
  HR_DOCUMENT_MAX_BYTES,
  HR_POLICY_SECTION_KEYS,
  HR_POLICY_SECTION_MAX,
  HR_POLICY_SECTION_TITLES,
  HR_POLICY_TEMPLATES,
  HR_POLICY_TEMPLATE_DISCLAIMER,
  emptyHrPolicyDraft,
  hrPolicyInputSchema,
  type HrPolicyDraftSections,
  type HrPolicySectionKey
} from "@timesheet/shared";
import { hiddenTextProblem, policyErrorMessage } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrPoliciesApi } from "../../services/hr-api";
import { ScopePicker, type ScopeValue } from "../attendance/ScopePicker";
import { Button } from "../ui/button";
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { FORM_FIELD_FULL, FormSection, RequiredMark } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

type Step = "start" | "review" | "audience";
type Origin = "file" | "template" | "blank";
const STEP_LABEL: Record<Step, string> = { start: "Start", review: "Review draft", audience: "Who it applies to" };
const STEP_NUMBER: Record<Step, number> = { start: 1, review: 2, audience: 3 };
const ACCEPT = ".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const extOf = (name: string) => name.toLowerCase().slice(name.lastIndexOf("."));

/** A client check only; the server sniffs the bytes and is authoritative. */
export function draftFileProblem(file: File | null): string | null {
  if (!file) return "Choose a file to upload.";
  if (file.size === 0) return "The file is empty.";
  if (file.size > HR_DOCUMENT_MAX_BYTES) return `Files can be at most ${HR_DOCUMENT_MAX_BYTES / (1024 * 1024)} MB.`;
  if (![".pdf", ".docx"].includes(extOf(file.name))) return "Upload a PDF or Word (.docx) file.";
  return null;
}

export function HrPolicyNewWizard({ onClose, sendingRef }: Readonly<{ onClose: () => void; sendingRef: MutableRefObject<boolean> }>) {
  const qc = useQueryClient();
  const base = useId();
  const [step, setStep] = useState<Step>("start");
  const [origin, setOrigin] = useState<Origin>("file");
  const [file, setFile] = useState<File | null>(null);
  const [templateId, setTemplateId] = useState<string>(HR_POLICY_TEMPLATES[0]?.id ?? "");
  const [asIs, setAsIs] = useState(false);
  const [aiUsed, setAiUsed] = useState(false);
  const [notFound, setNotFound] = useState<HrPolicySectionKey[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [sections, setSections] = useState<HrPolicyDraftSections>(emptyHrPolicyDraft);
  const [scope, setScope] = useState<ScopeValue>({ scopeEmploymentTypes: [], scopeSiteIds: [] });
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | "drafting" | "saving">(null);
  const options = useQuery({ queryKey: ["hr", "policies", "scope-options"], queryFn: hrPoliciesApi.scopeOptions, retry: false });
  const sites = (options.data?.sites ?? []).map((s) => ({ id: s.id.toLowerCase(), name: s.name }));
  const isPdf = file !== null && extOf(file.name) === ".pdf";

  const goReview = (next: { title: string; description: string; sections: HrPolicyDraftSections; notFound: HrPolicySectionKey[]; aiUsed: boolean; asIs: boolean }) => {
    setTitle(next.title);
    setDescription(next.description);
    setSections(next.sections);
    setNotFound(next.notFound);
    setAiUsed(next.aiUsed);
    setAsIs(next.asIs);
    setProblem(null);
    setStep("review");
  };

  const startTemplate = () => {
    const t = HR_POLICY_TEMPLATES.find((x) => x.id === templateId);
    if (!t) return setProblem("Choose a template.");
    goReview({ title: t.title, description: t.description, sections: { ...t.sections }, notFound: [], aiUsed: false, asIs: false });
  };

  const useAsIs = () => {
    const found = draftFileProblem(file);
    if (found) return setProblem(found);
    if (!isPdf) return setProblem("Only a PDF can be used as-is. Draft a Word file with AI, or save it as PDF first.");
    goReview({ title: "", description: "", sections: emptyHrPolicyDraft(), notFound: [], aiUsed: false, asIs: true });
  };

  const draftWithAi = async () => {
    const found = draftFileProblem(file);
    if (found || !file) return setProblem(found);
    setProblem(null);
    setBusy("drafting");
    try {
      const result = await hrPoliciesApi.draftFromFile(file);
      if (!result.aiUsed) {
        // AI off or could not read it: stay here and offer as-is / template / blank.
        setProblem(result.message ?? "AI drafting isn't available right now.");
        return;
      }
      goReview({ title: result.title, description: "", sections: result.sections, notFound: result.notFound, aiUsed: true, asIs: false });
    } catch (err) {
      // A 422 means the server opened the upload and could not read it (corrupt, password-protected); its message says which.
      const r = (err as { response?: { status?: number; data?: { message?: unknown } } } | null)?.response;
      const serverMessage = r?.status === 422 && typeof r.data?.message === "string" ? r.data.message : null;
      setProblem(serverMessage ?? policyErrorMessage(err, "Could not read the file. Try again."));
    } finally {
      setBusy(null);
    }
  };

  const toAudience = () => {
    const hidden = hiddenTextProblem(title, description, ...Object.values(sections));
    if (hidden) return setProblem(hidden);
    const parsed = hrPolicyInputSchema.safeParse({ title, description, scope: { employmentTypes: [], siteIds: [] } });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check the form and try again.");
    setProblem(null);
    setStep("audience");
  };

  const save = async () => {
    if (sendingRef.current) return;
    const parsed = hrPolicyInputSchema.safeParse({ title, description, scope: { employmentTypes: scope.scopeEmploymentTypes, siteIds: scope.scopeSiteIds } });
    if (!parsed.success) return setProblem(parsed.error.issues[0]?.message ?? "Check the form and try again.");
    setProblem(null);
    setBusy("saving");
    sendingRef.current = true;
    let created: { id: string } | null = null;
    try {
      created = await hrPoliciesApi.create(parsed.data);
      const hasText = Object.values(sections).some((v) => v.trim() !== "");
      if (asIs && file) await hrPoliciesApi.publishVersion(created.id, file, "");
      else if (hasText) await hrPoliciesApi.publishDraftVersion(created.id, sections);
      toast.success(asIs || hasText ? "Policy added and published." : "Policy added. Upload its first version when it is ready.");
      await qc.invalidateQueries({ queryKey: ["hr", "policies"] });
      sendingRef.current = false;
      onClose();
    } catch (err) {
      if (created) {
        // The policy exists; only its first version failed. Close and say so, rather than creating a duplicate on retry.
        toast.error(`Policy added, but its first version was not published: ${policyErrorMessage(err, "try uploading it again.")}`);
        await qc.invalidateQueries({ queryKey: ["hr", "policies"] });
        sendingRef.current = false;
        onClose();
        return;
      }
      setProblem(policyErrorMessage(err, "Could not save. Try again."));
    } finally {
      sendingRef.current = false;
      setBusy(null);
    }
  };

  const sending = busy !== null;
  const choice = (value: Origin, label: string, hint: string) => (
    <label className={`flex min-h-[44px] cursor-pointer items-start gap-2 rounded-md border p-3 text-sm ${origin === value ? "border-primary bg-primary/5" : "border-border"}`}>
      <input type="radio" name={`${base}-origin`} className="mt-1" checked={origin === value} onChange={() => { setOrigin(value); setProblem(null); }} />
      <span className="grid gap-0.5">
        <span className="font-medium">{label}</span>
        <span className="text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>New policy</DialogTitle>
        <DialogDescription>{`Step ${STEP_NUMBER[step]} of 3: ${STEP_LABEL[step]}. Nobody is asked to accept it until you save.`}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (step === "audience") runInBackground(save());
        }}
      >
        {step === "start" && (
          <FormSection title="Start from">
            <div role="radiogroup" aria-label="Start from" className={`grid min-w-0 gap-2 ${FORM_FIELD_FULL}`}>
              {choice("file", "Upload a file", "A PDF or Word (.docx) policy you already have.")}
              {choice("template", "Starter template", "Leave, code of conduct, POSH and more, to adapt.")}
              {choice("blank", "Blank", "Write it from scratch in the standard layout.")}
            </div>
            {origin === "file" && (
              <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
                <Label htmlFor={`${base}-file`}>
                  File
                  <RequiredMark />
                </Label>
                <input
                  id={`${base}-file`}
                  type="file"
                  accept={ACCEPT}
                  aria-required="true"
                  className="focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1 file:text-primary"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    setProblem(null);
                  }}
                />
                <p className="text-xs text-muted-foreground">{`PDF or Word (.docx), up to ${HR_DOCUMENT_MAX_BYTES / (1024 * 1024)} MB. Draft with AI reads it and lays it out for you to review; your file is not kept. Use my file as-is publishes the PDF unchanged (PDF only).`}</p>
              </div>
            )}
            {origin === "template" && (
              <div role="radiogroup" aria-label="Template" className={`grid min-w-0 gap-2 sm:grid-cols-2 ${FORM_FIELD_FULL}`}>
                {HR_POLICY_TEMPLATES.map((t) => (
                  <label key={t.id} className={`flex min-h-[44px] cursor-pointer items-start gap-2 rounded-md border p-3 text-sm ${templateId === t.id ? "border-primary bg-primary/5" : "border-border"}`}>
                    <input type="radio" name={`${base}-template`} className="mt-1" checked={templateId === t.id} onChange={() => setTemplateId(t.id)} />
                    <span className="grid gap-0.5">
                      <span className="font-medium">{t.title}</span>
                      <span className="text-xs text-muted-foreground">{t.description}</span>
                    </span>
                  </label>
                ))}
                <p className={`text-xs text-muted-foreground ${FORM_FIELD_FULL}`}>{HR_POLICY_TEMPLATE_DISCLAIMER}</p>
              </div>
            )}
          </FormSection>
        )}

        {step === "review" && (
          <>
            {aiUsed && <p className="rounded-md border border-border bg-muted/40 p-2 text-sm">Drafted by AI from your file. Check every section before you save; nothing is published until you do.</p>}
            {origin === "template" && <p className="rounded-md border border-border bg-muted/40 p-2 text-sm">{HR_POLICY_TEMPLATE_DISCLAIMER} Replace everything in [square brackets].</p>}
            <FormSection title="Policy">
              <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
                <Label htmlFor={`${base}-title`}>
                  Title
                  <RequiredMark />
                </Label>
                <Input id={`${base}-title`} aria-required="true" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
              </div>
              <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
                <Label htmlFor={`${base}-desc`}>Description</Label>
                <Textarea id={`${base}-desc`} rows={2} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
              {asIs && file && <p className={`text-sm ${FORM_FIELD_FULL}`}>{`Your file (${file.name}) will be published unchanged as the first version.`}</p>}
            </FormSection>
            {!asIs && (
              <FormSection title="Content">
                {HR_POLICY_SECTION_KEYS.map((k) => (
                  <div key={k} className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
                    <Label htmlFor={`${base}-${k}`}>{HR_POLICY_SECTION_TITLES[k]}</Label>
                    {notFound.includes(k) && (
                      <p id={`${base}-${k}-nf`} className="text-xs font-medium text-warning">
                        {`Not found in your file: ${HR_POLICY_SECTION_TITLES[k]}. Write it, or leave it empty to leave it out.`}
                      </p>
                    )}
                    <Textarea
                      id={`${base}-${k}`}
                      rows={k === "policy" ? 6 : 3}
                      maxLength={HR_POLICY_SECTION_MAX}
                      aria-describedby={notFound.includes(k) ? `${base}-${k}-nf` : undefined}
                      value={sections[k]}
                      onChange={(e) => setSections((s) => ({ ...s, [k]: e.target.value }))}
                    />
                  </div>
                ))}
              </FormSection>
            )}
          </>
        )}

        {step === "audience" && (
          <FormSection title="Who it applies to">
            <div className={FORM_FIELD_FULL}>
              <ScopePicker id={`${base}-scope`} what="policy" value={scope} onChange={setScope} sites={sites} />
            </div>
            {options.isError && (
              <div role="alert" className={`flex min-w-0 flex-wrap items-center gap-2 text-sm text-destructive ${FORM_FIELD_FULL}`}>
                <span>Could not load the work sites.</span>
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(options.refetch())}>
                  Try again
                </Button>
              </div>
            )}
          </FormSection>
        )}

        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter className="flex-wrap gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          {step !== "start" && (
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={() => { setProblem(null); setStep(step === "audience" ? "review" : "start"); }}>
              Back
            </Button>
          )}
          {step === "start" && origin === "file" && (
            <>
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={useAsIs}>
                Use my file as-is
              </Button>
              <Button type="button" className="min-h-[44px]" disabled={sending} onClick={() => runInBackground(draftWithAi())}>
                {busy === "drafting" ? "Drafting..." : "Draft with AI"}
              </Button>
            </>
          )}
          {step === "start" && origin !== "file" && (
            <Button
              type="button"
              className="min-h-[44px]"
              onClick={() => (origin === "template" ? startTemplate() : goReview({ title: "", description: "", sections: emptyHrPolicyDraft(), notFound: [], aiUsed: false, asIs: false }))}
            >
              Next
            </Button>
          )}
          {step === "review" && (
            <Button type="button" className="min-h-[44px]" onClick={toAudience}>
              Next
            </Button>
          )}
          {step === "audience" && (
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {busy === "saving" ? "Saving..." : "Save"}
            </Button>
          )}
        </DialogFooter>
      </form>
    </>
  );
}
