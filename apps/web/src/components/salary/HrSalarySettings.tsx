/** Workspace settings, Salary: who may do what (super admin), how long results are kept, and the set-up's steps. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Save, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_SALARY_RIGHT_LABELS, hrSalaryAccessInputSchema, hrSalaryRights, type HrSalaryAccessView, type HrSalaryRight } from "@timesheet/shared";
import { monthName, noticeText, setupSteps } from "../../lib/hr-salary";
import { useSalaryAccess, useSalaryModule } from "../../lib/use-hr-salary";
import { useHrmsStatus } from "../../lib/use-hrms";
import { HR_SALARY_ACCESS_KEY, HR_SALARY_KEY, SALARY_QUERY, hrSalaryApi } from "../../services/hr-salary-api";
import { useAuthStore } from "../../store/auth";
import { Tag } from "../exit-work/exit-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS } from "../people/hr-org-ui";
import { HrToggleRow, PeopleList } from "../people/HrSupportSettingsShared";
import type { PersonSource } from "../people/PersonPicker";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { Problem, TrialNote } from "./salary-ui";

const STEP_TAG = { DONE: { tone: "success", label: "Entered" }, WAITING: { tone: "info", label: "Waiting" }, TODO: { tone: "warning", label: "To do" }, OPTIONAL: { tone: "muted", label: "Optional" } } as const;

const RIGHT_HELP: Record<HrSalaryRight, string> = {
  prepare: "Work out and send a run, enter loans and recoveries.",
  approve: "Approve a run or send it back. Never their own preparation.",
  setup: "Enter and approve the set-up.",
  view: "Look at results and totals.",
  proofs: "Check what people declare for income tax, and their proofs. Opens no pay results.",
  files: "Make the files of an approved month, with everybody's amounts. Whole bank and identity numbers need the right to see HR values too."
};

export function HrSalarySettings({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const status = useHrmsStatus();
  const { entitled, enabled } = useSalaryModule();
  const superAdmin = useAuthStore((s) => s.user?.role === "SUPER_ADMIN");
  const access = useSalaryAccess();
  if (!status) return <Skeleton className="h-64 w-full" />;
  if (!entitled) return <HrEmptyState title="Salary and tax is not in your plan" description="It is part of the Team and Enterprise plans and is off until it is switched on." icon={Lock} />;
  if (!enabled) return <HrEmptyState title="Salary and tax is switched off" description="Switch it on under Modules. It needs Pay records and Payroll hand-off." icon={Lock} />;
  return (
    <div className="grid min-w-0 gap-4">
      <TrialNote text={noticeText(access.data)} />
      {superAdmin ? <Named readOnly={readOnly} /> : <HrReadOnlyNote>Only a super admin names who may prepare, approve, set up and see salary.</HrReadOnlyNote>}
      {access.data?.setup ? <Steps /> : <p className="text-sm text-muted-foreground">The set-up opens for the people named under Salary set-up.</p>}
    </div>
  );
}

function Steps() {
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "setup", ""], queryFn: () => hrSalaryApi.setup({}), ...SALARY_QUERY });
  if (q.isLoading) return <Skeleton className="h-32 w-full" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The set-up could not be loaded." onRetry={() => q.refetch()} />;
  return (
    <section aria-label="Set-up steps" className={HR_CARD_CLASS}>
      <h3 className="text-sm font-semibold">{`Set-up for ${monthName(q.data.month)}`}</h3>
      <ol className="grid gap-2">
        {setupSteps(q.data).map((s, i) => (
          <li key={s.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
            <span className="min-w-0 break-words">{`${i + 1}. ${s.title}: ${s.detail}`}</span>
            <Tag tone={STEP_TAG[s.state].tone}>{STEP_TAG[s.state].label}</Tag>
          </li>
        ))}
      </ol>
      <Problem text={q.data.legal} />
      {q.data.setupHint && <p className="break-words text-sm">{q.data.setupHint}</p>}
      {q.data.missing.length > 0 && <ul aria-label="Still missing" className="list-disc pl-5 text-sm text-muted-foreground">{q.data.missing.map((m) => <li key={m} className="break-words">{m}</li>)}</ul>}
      <Button asChild className="min-h-[44px] justify-self-start">
        <Link to="/app/people/salary/setup"><SlidersHorizontal className="h-4 w-4" aria-hidden="true" />Open the set-up</Link>
      </Button>
    </section>
  );
}

function Named({ readOnly }: Readonly<{ readOnly: boolean }>) {
  const q = useQuery({ queryKey: [...HR_SALARY_KEY, "named"], queryFn: hrSalaryApi.named, refetchOnWindowFocus: false, retry: false });
  if (q.isLoading) return <Skeleton className="h-48 w-full" />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The names could not be loaded." onRetry={() => q.refetch()} />;
  return <Editor key={q.data.version} view={q.data} readOnly={readOnly} />;
}

/** An outside payroll accountant may hold a right. Said beside the names, so nobody gives it by accident. */
function ExternalNote({ names }: Readonly<{ names: string[] }>) {
  if (names.length === 0) return null;
  return <p className="break-words text-xs font-medium">{`${names.join(", ")}: External ${names.length === 1 ? "account" : "accounts"}, so somebody outside the company sees people's salary here.`}</p>;
}

/** Active people of the workspace, an outside payroll accountant with an External account too. */
const RIGHT_HOLDERS: PersonSource = {
  key: (term) => [...HR_SALARY_KEY, "right-holders", term],
  find: async (term) => {
    const answer = await hrSalaryApi.findRightHolders(term);
    return { total: answer.total, people: answer.items.map((p) => ({ id: p.id, name: p.name, external: p.external, detail: [p.external ? "External" : null, p.employeeCode, p.jobTitle].filter(Boolean).join(" · ") || null })) };
  }
};

const LISTS = { prepare: "prepareIds", approve: "approveIds", setup: "setupIds", view: "viewIds", proofs: "proofIds", files: "fileIds" } as const;

function Editor({ view, readOnly }: Readonly<{ view: HrSalaryAccessView; readOnly: boolean }>) {
  const qc = useQueryClient();
  const [ids, setIds] = useState({ prepareIds: view.prepareIds, approveIds: view.approveIds, setupIds: view.setupIds, viewIds: view.viewIds, proofIds: view.proofIds, fileIds: view.fileIds });
  const [years, setYears] = useState(view.keepYears === null ? "" : String(view.keepYears));
  const [peopleSeeOwn, setPeopleSeeOwn] = useState(view.peopleSeeOwn);
  const [names, setNames] = useState<Record<string, string>>(() => Object.fromEntries(view.people.map((p) => [p.id, p.name])));
  const [invalid, setInvalid] = useState<string | null>(null);
  const [chosenExternal, setChosenExternal] = useState<string[]>([]);
  const write = useHrWrite<HrSalaryAccessView>("The names could not be saved.");
  const external = new Set([...view.people.filter((p) => p.external).map((p) => p.id), ...chosenExternal]);
  const submit = () => {
    const parsed = hrSalaryAccessInputSchema.safeParse({ version: view.version, ...ids, keepYears: years.trim() === "" ? null : Number(years), peopleSeeOwn });
    if (!parsed.success) return setInvalid(parsed.error.issues[0]?.message ?? "Check the fields.");
    setInvalid(null);
    write.run(() => hrSalaryApi.saveNamed(parsed.data), (next) => {
      toast.success("Saved");
      qc.setQueryData([...HR_SALARY_KEY, "named"], next);
      qc.invalidateQueries({ queryKey: HR_SALARY_ACCESS_KEY }).catch(() => undefined);
    });
  };
  return (
    <section aria-label="Who may do what" className={HR_CARD_CLASS}>
      <h3 className="text-sm font-semibold">Who may do what</h3>
      <p className="text-xs text-muted-foreground">No role includes these, not even yours, and nobody can name themselves.</p>
      <fieldset disabled={readOnly} className="grid min-w-0 gap-4">
        {hrSalaryRights.map((right) => (
          <div key={right} className="grid min-w-0 gap-1">
            <PeopleList
              label={HR_SALARY_RIGHT_LABELS[right]}
              ids={ids[LISTS[right]]}
              names={names}
              disabled={readOnly}
              source={RIGHT_HOLDERS}
              onChange={(next, added) => {
                if (added) setNames((all) => ({ ...all, [added.id]: added.name }));
                if (added?.external) setChosenExternal((all) => [...all, added.id]);
                setIds((now) => ({ ...now, [LISTS[right]]: next }));
              }}
            />
            <p className="text-xs text-muted-foreground">{RIGHT_HELP[right]}</p>
            <ExternalNote names={ids[LISTS[right]].filter((id) => external.has(id)).map((id) => names[id])} />
          </div>
        ))}
        <HrField label="Keep results for at least, years" help="Empty: not decided, so nothing is deleted.">{(p) => <Input {...p} className="min-h-[44px] sm:max-w-40" inputMode="numeric" value={years} onChange={(e) => setYears(e.target.value)} />}</HrField>
        <HrToggleRow
          id="salary-people-see-own"
          label="People can see their own results"
          hintId="salary-people-see-own-hint"
          hint="Off: nobody opens their own. On: every employee finds their approved months under My salary, with how each amount was worked out. Never a trial, a note or anybody else's result."
          checked={peopleSeeOwn}
          disabled={readOnly}
          onChange={setPeopleSeeOwn}
        />
      </fieldset>
      <Problem text={invalid ?? write.problem} />
      {!readOnly && <Button className="min-h-[44px] justify-self-start" disabled={write.pending} onClick={submit}><Save className="h-4 w-4" aria-hidden="true" />Save</Button>}
    </section>
  );
}
