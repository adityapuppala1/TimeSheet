/**
 * "Match departments and job titles": text typed on people's records that no department or designation owns yet. HR picks and
 * confirms each one (a spelling is added to that record); people's own text is never rewritten.
 */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, Plus, Sparkles } from "lucide-react";
import { useState } from "react";
import type { HrOrganisationView, HrUnmatchedText } from "@timesheet/shared";
import { mergeSuggestions, peopleCount, unmatchedKey } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_ORG_KEY, hrOrgApi } from "../../services/hr-org-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { revealProps } from "./ui";

/** More than this would push the departments themselves off the screen. */
const FIRST_SHOWN = 4;

export function HrOrgMatchPanel({ org, onCreate }: Readonly<{ org: HrOrganisationView; onCreate: (u: HrUnmatchedText) => void }>) {
  const [showAll, setShowAll] = useState(false);
  const qc = useQueryClient();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [newer, setNewer] = useState<HrUnmatchedText[] | null>(null);
  const items = mergeSuggestions(org.unmatched, newer);
  const shown = showAll ? items : items.slice(0, FIRST_SHOWN);

  const confirm = useMutation({
    mutationFn: (v: { kind: HrUnmatchedText["kind"]; text: string; targetId: string }) => hrOrgApi.addAlias(v),
    onSuccess: () => toast.success("Matched"),
    onError: (err: unknown) => toast.error("Could not match", { description: serverMessage(err, "Try again.") }),
    onSettled: () => runInBackground(qc.invalidateQueries({ queryKey: HR_ORG_KEY }))
  });
  const suggest = useMutation({
    mutationFn: hrOrgApi.suggest,
    onSuccess: (found) => {
      setNewer(found);
      toast.success("Suggestions updated");
    },
    onError: (err: unknown) => toast.error("Could not get suggestions", { description: serverMessage(err, "Try again.") })
  });

  if (items.length === 0 && org.peopleWithoutDepartment === 0) return null;
  return (
    <section aria-labelledby="hr-match-title" className={`${HR_CARD_CLASS} motion-safe:animate-fade-in`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="hr-match-title" className="text-sm font-semibold">Match departments and job titles</h2>
          <p className="text-sm text-muted-foreground">
            {items.length === 0 ? "Every typed name is matched." : "These names were typed on people's records. Choose what each one means. People's records are not changed."}
          </p>
          {org.peopleWithoutDepartment > 0 && <p className="text-xs text-muted-foreground">{`${peopleCount(org.peopleWithoutDepartment)} ${org.peopleWithoutDepartment === 1 ? "has" : "have"} no department.`}</p>}
        </div>
        {org.canEdit && org.aiMatching && items.length > 0 && (
          <Button variant="outline" className="min-h-[44px]" disabled={suggest.isPending} onClick={() => suggest.mutate()}>
            <Sparkles className="mr-2 h-4 w-4" aria-hidden="true" />
            {suggest.isPending ? "Asking AI..." : "Suggest more with AI"}
          </Button>
        )}
      </div>
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {shown.map((u, i) => {
            const key = unmatchedKey(u);
            const targets = (u.kind === "DEPARTMENT" ? org.departments : org.designations).filter((t) => !t.archived);
            const wanted = picked[key] ?? u.suggestion?.id ?? "";
            const value = targets.some((t) => t.id === wanted) ? wanted : "";
            const what = u.kind === "DEPARTMENT" ? "department" : "designation";
            return (
              <li key={key} {...revealProps(i, "grid min-w-0 gap-2 rounded-lg border border-border p-3 md:grid-cols-[minmax(0,1fr)_minmax(0,16rem)_auto] md:items-center")}>
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium">{u.text}</p>
                  <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {`${u.kind === "DEPARTMENT" ? "Department" : "Designation"} · ${peopleCount(u.people)}`}
                    {u.suggestion && <Badge variant="secondary">{u.suggestion.source === "ai" ? "Suggested by AI" : "Suggested"}</Badge>}
                  </p>
                </div>
                {org.canEdit && (
                  <>
                    <select aria-label={`${what} for ${u.text}`} className={HR_SELECT_CLASS} value={value} onChange={(e) => setPicked({ ...picked, [key]: e.target.value })}>
                      <option value="">{`Choose a ${what}`}</option>
                      {targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                    <div className="flex flex-wrap gap-2">
                      <Button className="min-h-[44px]" disabled={!value || confirm.isPending} onClick={() => confirm.mutate({ kind: u.kind, text: u.text, targetId: value })}>
                        <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        Confirm
                      </Button>
                      <Button variant="outline" className="min-h-[44px]" onClick={() => onCreate(u)}>
                        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
                        {`Create as new ${what}`}
                      </Button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {items.length > FIRST_SHOWN && (
        <Button variant="ghost" className="min-h-[44px] justify-self-start" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `Show all ${items.length}`}
        </Button>
      )}
    </section>
  );
}
