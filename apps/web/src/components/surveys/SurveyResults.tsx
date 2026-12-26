/** The results of a survey: the app's bars per question, the split as a table, own words, and the themes AI finds in them. */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { HR_SURVEY_BREAKDOWN_LABELS, HR_SURVEY_SMALL_GROUP, HR_SURVEY_THEMES_NOTE, type HrSurveyGroups, type HrSurveyQuestionResult, type HrSurveyResults as Results, type HrSurveyThemes, type HrSurveyView } from "@timesheet/shared";
import { HR_SURVEYS_KEY, hrSurveysApi } from "../../services/hr-surveys-api";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { InsightBars } from "../people/insights/Charts";
import { SupportAiCard } from "../support/support-ui";
import { Button } from "../ui/button";

const hidden = `Fewer than ${HR_SURVEY_SMALL_GROUP} people answered, so nothing is shown. This keeps people from being recognised.`;

export function SurveyResults({ s }: Readonly<{ s: HrSurveyView }>) {
  const q = useQuery({ queryKey: [...HR_SURVEYS_KEY, "results", s.id, s.version], queryFn: () => hrSurveysApi.results(s.id), retry: false, refetchOnWindowFocus: false });
  return (
    <section aria-label="Results" className="grid min-w-0 gap-4 border-t border-border pt-4">
      <h3 className="text-sm font-semibold">Results</h3>
      <Load q={q} fallback="The results could not be loaded.">{(r) => <Shown r={r} surveyId={s.id} />}</Load>
    </section>
  );
}

function Shown({ r, surveyId }: Readonly<{ r: Results; surveyId: string }>) {
  if (r.state === "NOT_CLOSED") return <p className="text-sm text-muted-foreground">The results of an anonymous survey show after it has closed. Looking earlier would show who said what.</p>;
  if (r.state === "TOO_FEW") return <p className="text-sm text-muted-foreground">{hidden}</p>;
  return (
    <ol className="grid min-w-0 gap-6">
      {r.questions.map((q, i) => <li key={q.id} className="min-w-0"><Question q={q} number={i + 1} r={r} surveyId={surveyId} /></li>)}
    </ol>
  );
}

const answersText = (n: number) => (n === 1 ? "1 answer" : `${n} answers`);
function headline(q: HrSurveyQuestionResult): string {
  if (q.answers === null) return hidden;
  return q.mean === null ? answersText(q.answers) : `${answersText(q.answers)}, ${q.mean.toFixed(1)} of 5 on average`;
}

function Question({ q, number, r, surveyId }: Readonly<{ q: HrSurveyQuestionResult; number: number; r: Results; surveyId: string }>) {
  const { counts } = q;
  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid min-w-0 gap-0.5">
        <h4 className="break-words text-sm font-medium">{`${number}. ${q.text}`}</h4>
        <p className="text-xs text-muted-foreground">{headline(q)}</p>
      </div>
      {counts && <InsightBars label="Answers" rows={q.options.map((label, i) => ({ label, value: counts[i] ?? 0 }))} />}
      {counts && r.breakdown !== "NONE" && <Split split={q.split ?? NO_GROUPS} options={q.options} by={HR_SURVEY_BREAKDOWN_LABELS[r.breakdown]} />}
      {q.texts && <Quotes texts={q.texts} />}
      {q.named && (
        <ul className="grid min-w-0 gap-2">
          {q.named.map((n, i) => <li key={`${n.person}-${i}`} className="min-w-0 rounded-lg border border-border p-3 text-sm"><p className="font-medium">{n.person}</p><p className="whitespace-pre-wrap break-words">{n.text}</p></li>)}
        </ul>
      )}
      {r.aiQuestions.includes(q.id) && <Themes surveyId={surveyId} questionId={q.id} />}
    </div>
  );
}

const NO_GROUPS: HrSurveyGroups = { groups: [], others: null };
const FIRST = 10;
function Quotes({ texts }: Readonly<{ texts: string[] }>) {
  const [all, setAll] = useState(false);
  const shown = all ? texts : texts.slice(0, FIRST);
  return (
    <>
      <ul className="grid min-w-0 gap-2">{shown.map((t, i) => <li key={`${i}-${t.slice(0, 20)}`} className="min-w-0 whitespace-pre-wrap break-words rounded-lg border border-border p-3 text-sm">{t}</li>)}</ul>
      {texts.length > shown.length && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setAll(true)}>{`Show all ${texts.length}`}</Button>}
      <p className="text-xs text-muted-foreground">In no order: it changes each time you open this.</p>
    </>
  );
}

function Split({ split, options, by }: Readonly<{ split: HrSurveyGroups; options: string[]; by: string }>) {
  const rows = [...split.groups, ...(split.others ? [{ name: "Smaller groups together", counts: split.others }] : [])];
  if (rows.length === 0) return <p className="text-xs text-muted-foreground">{`${by}: every group is too small to show.`}</p>;
  return (
    <div className="grid min-w-0 gap-1.5">
      <h5 className="text-xs font-medium text-muted-foreground">{by}</h5>
      <div role="group" tabIndex={0} aria-label={`${by}, answers per group`} className="focus-ring max-w-full overflow-x-auto rounded-lg border border-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border bg-muted/40">
              <th scope="col" className="px-3 py-2 text-left font-semibold">Group</th>
              {options.map((o) => <th key={o} scope="col" className="px-3 py-2 text-right font-semibold">{o}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => (
              <tr key={g.name} className="border-b border-border last:border-0">
                <th scope="row" className="px-3 py-2 text-left font-normal">{g.name}</th>
                {options.map((o, i) => <td key={o} className="px-3 py-2 text-right tabular-nums">{g.counts[i] ?? 0}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Themes({ surveyId, questionId }: Readonly<{ surveyId: string; questionId: string }>) {
  const [found, setFound] = useState<HrSurveyThemes | null>(null);
  const ask = useHrWrite<HrSurveyThemes>("No themes could be found. Try again.");
  return (
    <SupportAiCard
      title="Themes in these answers"
      tag="AI summary"
      source={found ? HR_SURVEY_THEMES_NOTE : undefined}
      actions={!found && <Button type="button" variant="outline" className="min-h-[44px]" disabled={ask.pending} onClick={() => ask.run(() => hrSurveysApi.themes(surveyId, questionId), setFound)}>{ask.pending ? "Reading..." : "Find the themes"}</Button>}
    >
      <div aria-live="polite">
        {found ? (
          <ul className="grid min-w-0 gap-2">{found.themes.map((t) => <li key={t.title} className="min-w-0 break-words text-sm"><span className="font-semibold">{t.title}</span><br />{t.detail}</li>)}</ul>
        ) : (
          <p className="text-sm text-muted-foreground">AI reads the answers without names and says what comes up often.</p>
        )}
      </div>
      {ask.problem && <p role="alert" className="text-sm text-destructive">{ask.problem}</p>}
    </SupportAiCard>
  );
}
