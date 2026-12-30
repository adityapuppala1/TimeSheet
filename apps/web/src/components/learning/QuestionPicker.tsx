/** Which questions of the bank a quiz asks. The whole bank is read, so a chosen question shows its words wherever it stands. */
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { HR_LEARNING_QUESTION_LABELS, HR_LEARNING_QUIZ_MAX_QUESTIONS, type HrLearningQuestionView } from "@timesheet/shared";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { Load } from "../joining/joining-ui";
import { HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { QuestionSheet } from "./QuestionsTab";

/** 2,000 questions of each: more than a workspace keeps. */
const PAGES_MAX = 40;
async function readBank(archived?: "true"): Promise<{ items: HrLearningQuestionView[]; topics: string[] }> {
  const items: HrLearningQuestionView[] = [];
  let topics: string[] = [];
  for (let page = 1; page <= PAGES_MAX; page += 1) {
    const next = await hrLearningApi.questions({ page: String(page), archived });
    items.push(...next.items);
    topics = next.topics;
    if (items.length >= next.total || next.items.length === 0) break;
  }
  return { items, topics };
}
const SHOWN = 30;

export function QuestionPicker({ chosen, onChange, error }: Readonly<{ chosen: string[]; onChange: (ids: string[]) => void; error?: string }>) {
  const q = useQuery({
    queryKey: [...HR_LEARNING_KEY, "questions", "bank"],
    queryFn: async () => {
      const [live, gone] = await Promise.all([readBank(), readBank("true")]);
      return { items: [...live.items, ...gone.items], topics: live.topics };
    },
    retry: false,
    refetchOnWindowFocus: false
  });
  const [topic, setTopic] = useState("");
  const [search, setSearch] = useState("");
  const [adding, setAdding] = useState(false);
  const toggle = (id: string, on: boolean) => onChange(on ? [...chosen, id] : chosen.filter((c) => c !== id));
  return (
    <fieldset className="grid min-w-0 gap-2" aria-describedby={error ? "learning-questions-error" : undefined}>
      <legend className="text-sm font-medium">{`Questions (${chosen.length} chosen)`}</legend>
      {error && <p id="learning-questions-error" role="alert" className="text-sm text-destructive">{error}</p>}
      <Load q={q} fallback="The question bank could not be loaded.">
        {({ items, topics }) => {
          const words = search.trim().toLocaleLowerCase("en");
          const fits = items.filter((x) => (chosen.includes(x.id) || !x.archived) && (!topic || x.topic === topic) && x.text.toLocaleLowerCase("en").includes(words));
          // What is chosen stands first and is never cut off.
          const own = fits.filter((x) => chosen.includes(x.id));
          const rest = fits.filter((x) => !chosen.includes(x.id));
          return (
            <>
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
                <select aria-label="Topic" className={HR_SELECT_CLASS} value={topic} onChange={(e) => setTopic(e.target.value)}>
                  <option value="">All topics</option>
                  {topics.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
                <Input type="search" aria-label="Search questions" placeholder="Search questions" className="min-h-[44px]" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              {items.length === 0 && <p className="text-sm text-muted-foreground">The bank is empty. Write the first question.</p>}
              <ul className="grid max-h-72 min-w-0 gap-1 overflow-y-auto">
                {[...own, ...rest.slice(0, SHOWN)].map((x) => (
                  <li key={x.id} className="min-w-0">
                    <label className="flex min-h-[44px] min-w-0 cursor-pointer items-start gap-3 rounded-lg border border-border px-3 py-2 text-sm">
                      <input
                        type="checkbox"
                        className="focus-ring mt-0.5 h-4 w-4 shrink-0 accent-primary"
                        checked={chosen.includes(x.id)}
                        disabled={!chosen.includes(x.id) && chosen.length >= HR_LEARNING_QUIZ_MAX_QUESTIONS}
                        onChange={(e) => toggle(x.id, e.target.checked)}
                      />
                      <span className="grid min-w-0">
                        <span className="min-w-0 break-words">{x.text}</span>
                        <span className="text-xs text-muted-foreground">{`${x.topic} · ${HR_LEARNING_QUESTION_LABELS[x.kind]}`}</span>
                        {x.archived && <Badge variant="muted" className="justify-self-start">Archived: no new attempt asks it</Badge>}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {rest.length > SHOWN && <p className="text-xs text-muted-foreground">{`${rest.length - SHOWN} more: search or pick a topic.`}</p>}
            </>
          );
        }}
      </Load>
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setAdding(true)}>Write a new question</Button>
      {adding && <QuestionSheet item={null} onClose={() => setAdding(false)} onSaved={(made) => { setAdding(false); onChange([...chosen, made.id]); }} />}
    </fieldset>
  );
}
