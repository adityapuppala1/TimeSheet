/** The question bank: one for the workspace, with topics. */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { HR_LEARNING_QUESTION_LABELS, hrLearningQuestionSchema, type HrLearningQuestionInput, type HrLearningQuestionView } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { fieldErrors } from "../../lib/hr-organisation";
import { runInBackground } from "../../lib/run-in-background";
import { Pager } from "../../pages/MyLearning";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { HrProblem } from "../hiring/HrConflict";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toaster";
import { EMPTY_QUESTION, QuestionFields } from "./QuestionFields";

const KEY = [...HR_LEARNING_KEY, "questions"] as const;

const quizText = (n: number) => (n === 1 ? "1 quiz" : `${n} quizzes`);

export function QuestionsTab() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [topic, setTopic] = useState("");
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<HrLearningQuestionView | "new" | null>(null);
  const [asking, setAsking] = useState<HrLearningQuestionView | null>(null);
  const write = useHrWrite<HrLearningQuestionView>();
  const term = useDebouncedValue(search.trim(), 250);
  const query = { q: term || undefined, topic: topic || undefined, archived: archived ? ("true" as const) : undefined, page: page > 1 ? String(page) : undefined };
  const q = useQuery({ queryKey: [...KEY, "list", query], queryFn: () => hrLearningApi.questions(query), placeholderData: keepPreviousData, retry: false });
  const reload = () => {
    write.clear();
    runInBackground(qc.invalidateQueries({ queryKey: KEY }));
  };
  const archive = (x: HrLearningQuestionView, on: boolean) =>
    write.run(() => hrLearningApi.archiveQuestion(x.id, x.version, on), () => {
      toast.success(on ? "Archived." : "Back in use.");
      reload();
    });
  const filtered = Boolean(term || topic || archived);
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Input type="search" aria-label="Search questions" placeholder="Search questions" className="min-h-[44px] w-full sm:max-w-xs" maxLength={100} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select aria-label="Topic" className={`${HR_SELECT_CLASS} sm:max-w-56`} value={topic} onChange={(e) => { setTopic(e.target.value); setPage(1); }}>
          <option value="">All topics</option>
          {(q.data?.topics ?? []).map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <label className="flex min-h-[44px] items-center gap-2 text-sm text-muted-foreground"><Switch checked={archived} onCheckedChange={(on) => { setArchived(on); setPage(1); }} />Archived</label>
        <Button className="min-h-[44px] sm:ml-auto" onClick={() => setOpen("new")}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New question</Button>
      </div>
      <HrProblem text={write.problem} onReload={write.conflict ? reload : undefined} />
      <Load q={q} fallback="The questions could not be loaded.">
        {(data) =>
          data.items.length === 0 ? (
            <HrEmptyState title={filtered ? "No question matches" : "No questions yet"} description={filtered ? "Try other words or another topic." : "Write questions here, then choose them in a quiz."} />
          ) : (
            <>
              <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
                {data.items.map((x) => (
                  <li key={x.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="break-words text-sm font-medium">{x.text}</p>
                      <p className="break-words text-xs text-muted-foreground">{`${x.topic} · ${HR_LEARNING_QUESTION_LABELS[x.kind]} · asked by ${quizText(x.quizzes)}`}</p>
                    </div>
                    {x.archived && <Badge variant="muted">Archived</Badge>}
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" className="min-h-[44px]" aria-label={`Edit: ${x.text}`} onClick={() => setOpen(x)}>Edit</Button>
                      {x.archived ? (
                        <Button variant="ghost" className="min-h-[44px]" aria-label={`Use again: ${x.text}`} disabled={write.pending} onClick={() => archive(x, false)}>Use again</Button>
                      ) : (
                        <Button variant="ghost" className="min-h-[44px]" aria-label={`Archive: ${x.text}`} disabled={write.pending} onClick={() => setAsking(x)}>Archive</Button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
              <Pager page={data.page} pages={Math.max(1, Math.ceil(data.total / data.pageSize))} onPage={setPage} />
            </>
          )
        }
      </Load>
      {open !== null && <QuestionSheet item={open === "new" ? null : open} onClose={() => setOpen(null)} onSaved={() => setOpen(null)} />}
      {asking && <HrConfirmDialog open title="Archive this question?" body="No new attempt asks it. Attempts already made keep it." action="Archive" onConfirm={() => { const x = asking; setAsking(null); archive(x, true); }} onClose={() => setAsking(null)} />}
    </div>
  );
}

export function QuestionSheet({ item, onClose, onSaved }: Readonly<{ item: HrLearningQuestionView | null; onClose: () => void; onSaved: (q: HrLearningQuestionView) => void }>) {
  const qc = useQueryClient();
  const [value, setValue] = useState<HrLearningQuestionInput>(item ? { topic: item.topic, kind: item.kind, text: item.text, options: item.options, explanation: item.explanation } : EMPTY_QUESTION);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrLearningQuestionView>("Could not save the question. Try again.");
  const submit = () => {
    const parsed = hrLearningQuestionSchema.safeParse(value);
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(() => (item ? hrLearningApi.saveQuestion(item.id, item.version, parsed.data) : hrLearningApi.createQuestion(parsed.data)), (made) => {
      toast.success("Saved.");
      runInBackground(qc.invalidateQueries({ queryKey: KEY }));
      onSaved(made);
    });
  };
  return (
    <HrSheetForm title={item ? "Edit the question" : "New question"} description={item && item.quizzes > 0 ? "Attempts already made keep the old words." : undefined} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <QuestionFields value={value} onChange={setValue} errors={errors} />
      {write.conflict && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => { runInBackground(qc.invalidateQueries({ queryKey: KEY })); onClose(); }}>Close and load the latest</Button>}
    </HrSheetForm>
  );
}
