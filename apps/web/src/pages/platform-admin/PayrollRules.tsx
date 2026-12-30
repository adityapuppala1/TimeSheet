/**
 * /platform-admin/payroll-rules: the legal rules of salary and tax. The list starts empty; a draft applies to nobody.
 * A rule is approved by an owner who did not write it, and each approval names the payroll professional.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { isCancel } from "axios";
import { Link } from "react-router";
import { hrSalaryFileKinds, PAYROLL_RULE_STANDING_LABELS, payrollPlatformSaveSchema, payrollRuleKinds, payrollRuleStandings, type PayrollProfessional, type PayrollRuleView, type PayrollRulesView } from "@timesheet/shared";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Skeleton } from "../../components/ui/skeleton";
import { Textarea } from "../../components/ui/textarea";
import { toast } from "../../components/ui/toaster";
import { approvalText, PAYROLL_KIND_LABELS, readRule, ruleDraft, RULE_STATE_LABELS, TAX_YEAR_ANSWERS, taxYearAnswer, taxYearAnswerText } from "../../lib/payroll-rules";
import { serverMessage } from "../../lib/payroll";
import { PAYROLL_RULES_KEY, payrollRulesApi } from "../../services/payroll-rules-api";
import { usePlatformAdminAuthStore } from "../../store/platform-admin-auth";
import { ConsolePage, ConsoleSection, Field, FieldGrid, PRIMARY_BTN, QueryFailed, SwitchField, shortDate } from "./console-ui";

const RULE_BADGE = { APPROVED: "success", DRAFT: "warning", WITHDRAWN: "destructive" } as const;
const untilText = (to: string | null) => (to ? " to " + shortDate(to) : "");
const SELECT = "focus-ring h-11 min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";
const BTN = "min-h-[44px]";
type Answer = PayrollRulesView | { pending: true; message?: string };
type Sheet = null | { edit: PayrollRuleView | null } | { approve: PayrollRuleView } | { end: PayrollRuleView } | { withdraw: PayrollRuleView } | { platformApproval: true } | { takeBack: true };

export function PlatformPayrollRulesPage() {
  const qc = useQueryClient();
  const role = usePlatformAdminAuthStore((s) => s.admin?.role);
  const operate = role === "OWNER" || role === "OPERATOR";
  const owner = role === "OWNER";
  const [sheet, setSheet] = useState<Sheet>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const q = useQuery({ queryKey: PAYROLL_RULES_KEY, queryFn: payrollRulesApi.list });
  const write = useMutation({
    mutationFn: (call: () => Promise<Answer>) => call(),
    onSuccess: (answer) => {
      setSheet(null);
      setProblem(null);
      if ("platform" in answer) {
        qc.setQueryData(PAYROLL_RULES_KEY, answer);
        toast.success("Saved");
      } else {
        toast.success("Waiting for another owner", { description: answer.message ?? "Another owner agrees in Approvals. Until then nothing changes." });
        qc.invalidateQueries({ queryKey: PAYROLL_RULES_KEY }).catch(() => undefined);
      }
    },
    onError: (e) => {
      // Backing out of the reason question is not a failure.
      if (isCancel(e)) return;
      setProblem(serverMessage(e, "That could not be saved."));
      // Somebody else wrote in between: read it again so the next try carries the right version.
      qc.invalidateQueries({ queryKey: PAYROLL_RULES_KEY }).catch(() => undefined);
    }
  });
  const run = (call: () => Promise<Answer>) => {
    setProblem(null);
    write.mutate(call);
  };
  const open = (next: Sheet) => {
    setProblem(null);
    setSheet(next);
  };
  const view = q.data;
  return (
    <ConsolePage
      title="Legal rules of salary and tax"
      eyebrow="Tenants"
      description="The dated rules every workspace's salary is worked out from. A draft applies to nobody. Nothing here pays anybody or files anything."
      actions={
        operate && (
          <>
            {view && view.draftsToLoad > 0 && <Button variant="outline" className={BTN} disabled={write.isPending} onClick={() => run(payrollRulesApi.loadDrafts)}>{`Load ${view.draftsToLoad} researched drafts`}</Button>}
            <Button className={`${BTN} ${PRIMARY_BTN}`} onClick={() => open({ edit: null })}>Enter a rule</Button>
          </>
        )
      }
    >
      {q.isError && <QueryFailed what="The legal rules" error={q.error} onRetry={() => q.refetch()} retrying={q.isFetching} />}
      {q.isLoading && <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the rules" />}
      {!sheet && problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {view && (
        <>
          <ConsoleSection title="This installation" description={approvalText(view.platform)}>
            <Platform key={view.platform.version} view={view} owner={owner} saving={write.isPending} onSave={(body) => run(() => payrollRulesApi.savePlatform(body))} onTakeBack={() => open({ takeBack: true })} onApproval={() => open({ platformApproval: true })} />
          </ConsoleSection>
          {view.owners < 2 && (
            <ConsoleSection title="A second owner is needed">
              <div role="status" className="grid min-w-0 gap-2 text-sm">
                <p>Whoever writes a rule can't approve it, and a professional's approval needs a second owner who agrees. This installation has one active owner, so nothing here can be approved.</p>
                <p>Add the second owner on the server that runs the API, because the console asks two owners before it adds one:</p>
                <code tabIndex={0} aria-label="Command that adds an owner" className="focus-ring max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs">{'npm run control:create-owner -w apps/api -- --email=<address> --name="<name>" --reason="Second approver"'}</code>
                <Link className="focus-ring inline-flex min-h-[44px] items-center justify-self-start font-medium underline" to="/platform-admin/access">See who has access</Link>
              </div>
            </ConsoleSection>
          )}
          {view.gaps.length > 0 && (
            <ConsoleSection title="What a run of this month would miss">
              <ul className="list-disc pl-5 text-sm">{view.gaps.map((g) => <li key={g} className="break-words">{g}</li>)}</ul>
            </ConsoleSection>
          )}
          <ConsoleSection title="Rules" flush>
            {view.rules.length === 0 ? (
              <p className="p-5 text-sm text-muted-foreground">No rule is entered. Load the researched drafts, check each against its source, and have it approved.</p>
            ) : (
              <ul className="grid min-w-0 divide-y divide-border">
                {view.rules.map((r) => (
                  <li key={r.id} className="grid min-w-0 gap-1.5 p-4 sm:p-5">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h3 className="min-w-0 break-words text-sm font-semibold">{`${PAYROLL_KIND_LABELS[r.kind]}, ${r.scope}`}</h3>
                      <Badge variant={RULE_BADGE[r.state]}>{RULE_STATE_LABELS[r.state]}</Badge>
                    </div>
                    <p className="break-words text-sm text-muted-foreground">{`From ${shortDate(r.from)}${untilText(r.to)}. ${PAYROLL_RULE_STANDING_LABELS[r.standing]}.`}</p>
                    <p className="break-words text-sm">{`${r.source.title}, ${r.source.reference}, issued ${shortDate(r.source.issuedOn)}`}</p>
                    <p className="break-all text-xs text-muted-foreground">{r.source.address}</p>
                    {r.note && <p className="break-words text-xs text-muted-foreground">{r.note}</p>}
                    <p className="break-words text-xs text-muted-foreground">
                      {[`Entered by ${r.enteredBy}`, r.approvedBy && `approved by ${r.approvedBy}`, r.professional && `professional: ${r.professional.name}, ${r.professional.qualification}, ${shortDate(r.professional.confirmedOn)}`, r.withdrawnReason && `withdrawn: ${r.withdrawnReason}`].filter(Boolean).join("; ")}
                    </p>
                    {r.kind === "TAX_YEAR_OF_PAY" && <p className="break-words text-sm font-medium">{taxYearAnswerText(r.values)}</p>}
                    <details className="group">
                      <summary className="focus-ring flex min-h-[44px] cursor-pointer list-none items-center gap-2 rounded text-sm font-medium"><ChevronRight className="h-4 w-4 shrink-0 motion-safe:transition-transform group-open:rotate-90" aria-hidden="true" />Values</summary>
                      <pre tabIndex={0} aria-label="Values of this rule" className="focus-ring max-h-96 max-w-full overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-3 text-xs">{JSON.stringify(r.values, null, 2)}</pre>
                    </details>
                    {r.state !== "WITHDRAWN" && (
                      <div className="flex flex-wrap gap-2">
                        {r.can.edit && <Button variant="outline" className={BTN} onClick={() => open({ edit: r })}>Change draft</Button>}
                        {r.can.approve && <Button className={`${BTN} ${PRIMARY_BTN}`} onClick={() => open({ approve: r })}>Approve</Button>}
                        {r.state === "DRAFT" && !r.can.approve && <p className="self-center text-xs text-muted-foreground">An owner who did not write it approves it.</p>}
                        {operate && r.state === "APPROVED" && <Button variant="outline" className={BTN} onClick={() => open({ end: r })}>Set a last day</Button>}
                        {operate && <Button variant="ghost" className={BTN} onClick={() => open({ withdraw: r })}>Withdraw</Button>}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </ConsoleSection>
        </>
      )}
      {sheet && "edit" in sheet && <RuleForm rule={sheet.edit} saving={write.isPending} problem={problem} onClose={() => setSheet(null)} onSave={(rule) => run(() => (sheet.edit ? payrollRulesApi.change(sheet.edit.id, sheet.edit.version, rule) : payrollRulesApi.enter(rule)))} />}
      {sheet && "approve" in sheet && (
        <ProfessionalForm
          title="Approve this rule"
          description={[`${PAYROLL_KIND_LABELS[sheet.approve.kind]}, ${sheet.approve.scope}.`, sheet.approve.kind === "TAX_YEAR_OF_PAY" && taxYearAnswerText(sheet.approve.values), "Name the professional who checked it against the source."].filter(Boolean).join(" ")}
          saving={write.isPending}
          problem={problem}
          onClose={() => setSheet(null)}
          onSave={(who) => run(() => payrollRulesApi.approve(sheet.approve.id, sheet.approve.version, who))}
        />
      )}
      {sheet && "platformApproval" in sheet && view && (
        <ProfessionalForm
          title="Record the professional's approval"
          description="The rules and the worked examples as a whole. Another platform owner agrees in Approvals before it counts. Until then, and for any later version of the calculation, every run stays a trial."
          saving={write.isPending}
          problem={problem}
          onClose={() => setSheet(null)}
          action="Ask for approval"
          onSave={(who) => run(() => payrollRulesApi.requestApproval(view.platform.version, who))}
        />
      )}
      {sheet && "takeBack" in sheet && view && (
        <Shell title="Take the approval back?" action="Take it back" saving={write.isPending} problem={problem} onClose={() => setSheet(null)} onSubmit={() => run(() => payrollRulesApi.takeBackApproval(view.platform.version))}>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>It counts at once, in every workspace.</li>
            <li>From then on every salary run is a trial and can't be approved or paid. Runs that wait for approval go no further.</li>
            <li>Months that are approved or paid already stay as they are.</li>
            <li>To have it again, a professional has to be named anew and two owners have to agree.</li>
          </ul>
          <p className="text-sm text-muted-foreground">You are asked for the reason next. It is kept on record.</p>
        </Shell>
      )}
      {sheet && "end" in sheet && <OneFieldForm title="Set a last day" label="Last day" type="date" saving={write.isPending} problem={problem} onClose={() => setSheet(null)} onSave={(to) => run(() => payrollRulesApi.end(sheet.end.id, sheet.end.version, to))} />}
      {sheet && "withdraw" in sheet && <OneFieldForm title="Withdraw this rule" label="Why" type="text" description="Approved months that used it are flagged. Nothing is changed by itself." saving={write.isPending} problem={problem} onClose={() => setSheet(null)} onSave={(reason) => run(() => payrollRulesApi.withdraw(sheet.withdraw.id, sheet.withdraw.version, reason))} />}
    </ConsolePage>
  );
}

type PlatformBody = Parameters<typeof payrollRulesApi.savePlatform>[0];

function Platform({ view, owner, saving, onSave, onApproval, onTakeBack }: Readonly<{ view: PayrollRulesView; owner: boolean; saving: boolean; onSave: (body: PlatformBody) => void; onApproval: () => void; onTakeBack: () => void }>) {
  const p = view.platform;
  const [enabled, setEnabled] = useState(p.enabled);
  const [lastCheckOn, setLastCheckOn] = useState(p.lastCheckOn ?? "");
  const [invalid, setInvalid] = useState<string | null>(null);
  const waits = p.approvalWaits;
  const save = () => {
    const parsed = payrollPlatformSaveSchema.safeParse({ version: p.version, enabled, lastCheckOn: lastCheckOn || null });
    if (!parsed.success) return setInvalid(parsed.error.issues[0]?.message ?? "Check the fields.");
    setInvalid(null);
    onSave(parsed.data);
  };
  return (
    <div className="grid min-w-0 gap-4">
      <FieldGrid>
        <SwitchField label="Salary and tax can be switched on" hint="Off: no workspace has the module, whatever its plan says." checked={enabled} onCheckedChange={setEnabled} disabled={!owner} />
        <Field label="Last checked for new notifications" htmlFor="last-check">
          <Input id="last-check" type="date" className="h-11 min-h-[44px]" disabled={!owner} value={lastCheckOn} onChange={(e) => setLastCheckOn(e.target.value)} />
        </Field>
      </FieldGrid>
      {waits && (
        <div role="status" className="grid min-w-0 gap-1 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <p className="font-semibold">Approval asked for, waiting for another owner</p>
          <p className="break-words">{`${waits.professional.name}, ${waits.professional.qualification}, confirmed on ${shortDate(waits.professional.confirmedOn)}.`}</p>
          <p className="break-words text-muted-foreground">{`Asked by ${waits.requestedBy} on ${shortDate(waits.requestedAt)}; lapses on ${shortDate(waits.expiresAt)}. Nothing changes until it is agreed. Saving anything here before then makes the request fail.`}</p>
          <Link className="focus-ring inline-flex min-h-[44px] items-center justify-self-start font-medium underline" to="/platform-admin/approvals">Open Approvals</Link>
        </div>
      )}
      {invalid && <p role="alert" className="text-sm text-destructive">{invalid}</p>}
      {owner ? (
        <div className="flex flex-wrap gap-2">
          <Button className={`${BTN} ${PRIMARY_BTN}`} disabled={saving} onClick={save}>Save</Button>
          {!waits && (!p.approval || p.approvalOutdated) && <Button variant="outline" className={BTN} disabled={saving} onClick={onApproval}>Record the professional's approval</Button>}
          {p.approval && <Button variant="ghost" className={BTN} disabled={saving} onClick={onTakeBack}>Take the approval back</Button>}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Only an owner changes these.</p>
      )}
    </div>
  );
}

function Shell({ title, description, problem, saving, action = "Save", onClose, onSubmit, children }: Readonly<{ title: string; description?: string; problem: string | null; saving: boolean; action?: string; onClose: () => void; onSubmit: () => void; children: React.ReactNode }>) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl [&>button:last-child]:right-5">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className={description ? undefined : "sr-only"}>{description ?? title}</DialogDescription>
        </DialogHeader>
        <form noValidate className="grid min-w-0 gap-4" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
          {children}
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className={BTN} onClick={onClose}>Cancel</Button>
            <Button type="submit" className={`${BTN} ${PRIMARY_BTN}`} disabled={saving}>{saving ? "Saving…" : action}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ProfessionalForm({ title, description, action = "Record approval", saving, problem, onClose, onSave }: Readonly<{ title: string; description: string; action?: string; saving: boolean; problem: string | null; onClose: () => void; onSave: (who: PayrollProfessional) => void }>) {
  const [who, setWho] = useState({ name: "", qualification: "", confirmedOn: "" });
  const [invalid, setInvalid] = useState<string | null>(null);
  const submit = () => {
    if (!who.name.trim() || !who.qualification.trim() || !who.confirmedOn) return setInvalid("Enter the name, the qualification and the day.");
    setInvalid(null);
    onSave(who);
  };
  return (
    <Shell title={title} description={description} action={action} saving={saving} problem={invalid ?? problem} onClose={onClose} onSubmit={submit}>
      <Field label="Professional's name" htmlFor="pro-name"><Input id="pro-name" className="h-11 min-h-[44px]" maxLength={120} value={who.name} onChange={(e) => setWho({ ...who, name: e.target.value })} /></Field>
      <Field label="Qualification" htmlFor="pro-qualification"><Input id="pro-qualification" className="h-11 min-h-[44px]" maxLength={120} value={who.qualification} onChange={(e) => setWho({ ...who, qualification: e.target.value })} /></Field>
      <Field label="Confirmed on" htmlFor="pro-day"><Input id="pro-day" type="date" className="h-11 min-h-[44px]" value={who.confirmedOn} onChange={(e) => setWho({ ...who, confirmedOn: e.target.value })} /></Field>
    </Shell>
  );
}

function OneFieldForm({ title, label, type, description, saving, problem, onClose, onSave }: Readonly<{ title: string; label: string; type: "date" | "text"; description?: string; saving: boolean; problem: string | null; onClose: () => void; onSave: (value: string) => void }>) {
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState<string | null>(null);
  return (
    <Shell title={title} description={description} saving={saving} problem={invalid ?? problem} onClose={onClose} onSubmit={() => (value.trim() ? onSave(value.trim()) : setInvalid("Fill in the field."))}>
      <Field label={label} htmlFor="one-field"><Input id="one-field" type={type} className="h-11 min-h-[44px]" maxLength={500} value={value} onChange={(e) => setValue(e.target.value)} /></Field>
    </Shell>
  );
}

/** Where a format goes and what it holds. No layout is suggested: it comes from the official description. */
const FORMAT_HINTS = {
  scope: "IN/PF, IN/ESI, IN/TAX, IN/JOURNAL, IN/BANK or IN/BANK-ABCD for one bank; a state like IN-KA for professional tax.",
  values: `name, file (${hrSalaryFileKinds.join(", ")}), extension (csv or txt), separator, headerRow, byteOrderMark, ascii, lineEnd (CRLF or LF), columns: each with header, field or null, text, style or null, mayBeEmpty. Take it from the official description.`
};

function RuleForm({ rule, saving, problem, onClose, onSave }: Readonly<{ rule: PayrollRuleView | null; saving: boolean; problem: string | null; onClose: () => void; onSave: (input: Extract<ReturnType<typeof readRule>, { rule: unknown }>["rule"]) => void }>) {
  const [d, setD] = useState(() => ruleDraft(rule));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<typeof d>) => setD((now) => ({ ...now, ...patch }));
  const submit = () => {
    const read = readRule(d);
    if ("errors" in read) return setErrors(read.errors);
    setErrors({});
    onSave(read.rule);
  };
  const input = (key: "scope" | "from" | "to" | "title" | "reference" | "issuedOn" | "address" | "note", label: string, type = "text", errorKey: string = key, hint?: string) => (
    <Field label={label} htmlFor={`rule-${key}`} error={errors[errorKey]} hint={hint}>
      <Input id={`rule-${key}`} type={type} className="h-11 min-h-[44px]" aria-invalid={Boolean(errors[errorKey])} value={d[key]} onChange={(e) => set({ [key]: e.target.value })} />
    </Field>
  );
  return (
    <Shell title={rule ? "Change the draft" : "Enter a rule"} description="It is a draft until an owner who did not write it approves it." saving={saving} problem={problem} onClose={onClose} onSubmit={submit}>
      <FieldGrid>
        <Field label="Kind" htmlFor="rule-kind">
          <select id="rule-kind" className={SELECT} value={d.kind} onChange={(e) => set({ kind: e.target.value as typeof d.kind })}>{payrollRuleKinds.map((k) => <option key={k} value={k}>{PAYROLL_KIND_LABELS[k]}</option>)}</select>
        </Field>
        {input("scope", "Where", "text", "scope", d.kind === "FILE_FORMAT" ? FORMAT_HINTS.scope : "IN, a state like IN-KA, or IN/NEW and IN/OLD.")}
        {input("from", "First day", "date")}
        {input("to", "Last day", "date", "to", "Empty: no end.")}
      </FieldGrid>
      {d.kind === "TAX_YEAR_OF_PAY" ? (
        <TaxYearQuestion values={d.values} error={errors.values} onChange={(values) => set({ values })} />
      ) : (
        <Field label="Values (JSON)" htmlFor="rule-values" error={errors.values} hint={d.kind === "FILE_FORMAT" ? FORMAT_HINTS.values : "The server checks them against the shape of the kind."}>
          <Textarea id="rule-values" rows={10} spellCheck={false} className="font-mono text-xs" value={d.values} onChange={(e) => set({ values: e.target.value })} />
        </Field>
      )}
      <FieldGrid>
        {input("title", "Source", "text", "source.title")}
        {input("reference", "Number or paragraph", "text", "source.reference")}
        {input("issuedOn", "Issued on", "date", "source.issuedOn")}
        {input("address", "Where it can be read", "text", "source.address")}
        <Field label="What the source is worth" htmlFor="rule-standing">
          <select id="rule-standing" className={SELECT} value={d.standing} onChange={(e) => set({ standing: e.target.value as typeof d.standing })}>{payrollRuleStandings.map((s) => <option key={s} value={s}>{PAYROLL_RULE_STANDING_LABELS[s]}</option>)}</select>
        </Field>
        {input("note", "Note")}
      </FieldGrid>
    </Shell>
  );
}

function TaxYearQuestion({ values, error, onChange }: Readonly<{ values: string; error?: string; onChange: (values: string) => void }>) {
  const chosen = taxYearAnswer(values)?.follows;
  return (
    <fieldset className="grid min-w-0 gap-1" aria-describedby="tax-year-help">
      <legend className="mb-1 text-sm font-medium">The salary of March is paid in April. Which of the two decides the tax year of its tax?</legend>
      {TAX_YEAR_ANSWERS.map((a) => (
        <label key={a.follows} className="flex min-h-[44px] items-center gap-3 text-sm">
          <input type="radio" name="tax-year-follows" className="h-5 w-5 shrink-0 accent-primary" checked={chosen === a.follows} onChange={() => onChange(JSON.stringify({ follows: a.follows }, null, 2))} />
          <span>{a.label}</span>
        </label>
      ))}
      <p id="tax-year-help" className="text-xs text-muted-foreground">Where is IN. The first and last day are days of salary months, and have to cover the whole of March.</p>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </fieldset>
  );
}
