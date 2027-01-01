/** /app/people/surveys: the surveys HR runs, with how many have answered. */
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { hrSurveyAnsweredText, type HrSurveyRow, type HrSurveyView } from "@timesheet/shared";
import { Load } from "../components/joining/joining-ui";
import { TagFilter } from "../components/rich/TagFilter";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { SurveyDetail } from "../components/surveys/SurveyDetail";
import { SurveyForm } from "../components/surveys/SurveyForm";
import { PromiseBadge } from "../components/surveys/SurveyPromise";
import { SurveyStateBadge } from "../components/surveys/SurveyStateBadge";
import { Button } from "../components/ui/button";
import { longDateTime } from "../lib/local-moment";
import { HR_SURVEYS_KEY, hrSurveysApi } from "../services/hr-surveys-api";

export function PeopleSurveysPage() {
  const [params, setParams] = useSearchParams();
  const [form, setForm] = useState<HrSurveyView | "new" | null>(null);
  const tag = params.get("tag") ?? undefined;
  const list = useQuery({ queryKey: [...HR_SURVEYS_KEY, "list", tag ?? ""], queryFn: () => hrSurveysApi.list(tag), retry: false });
  const openId = params.get("id");
  const open = (id: string | null) => setParams({ ...(tag && { tag }), ...(id !== null && { id }) }, { replace: true });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="HR surveys"
        icon={ClipboardList}
        description="Up to ten questions, with or without names."
        actions={list.data?.can.write && <Button className="min-h-[44px]" onClick={() => setForm("new")}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New survey</Button>}
      />
      {tag && <TagFilter tag={tag} onClear={() => setParams({}, { replace: true })} />}
      <Load q={list} fallback="The surveys could not be loaded.">
        {({ items }) => {
          if (items.length > 0) return <Rows items={items} onOpen={open} />;
          return tag ? <HrEmptyState title="No survey has this hashtag" description="Remove the filter to see all of them." /> : <HrEmptyState title="No surveys yet" description="Write the first one. It stays a draft until you publish it." />;
        }}
      </Load>
      {openId && form === null && <SurveyDetail id={openId} onClose={() => open(null)} onEdit={setForm} />}
      {form !== null && <SurveyForm item={form === "new" ? null : form} tagChoices={list.data?.items.flatMap((s) => s.tags)} onClose={() => setForm(null)} onSaved={(s) => { setForm(null); open(s.id); }} />}
    </div>
  );
}

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 p-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_minmax(0,2fr)_7rem_8rem_7rem]";

function Rows({ items, onOpen }: Readonly<{ items: HrSurveyRow[]; onOpen: (id: string) => void }>) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
      <div aria-hidden="true" className={`${ROW} !hidden border-b border-border text-xs font-medium text-muted-foreground lg:!grid`}>
        <span>Title</span><span>For</span><span>Closes</span><span>Answered</span><span>Names</span><span>Status</span>
      </div>
      <ul className="grid min-w-0 grid-cols-1 divide-y divide-border">
        {items.map((s) => (
          <li key={s.id} className={ROW}>
            <button type="button" className="focus-ring min-h-[44px] min-w-0 break-words rounded text-left text-sm font-semibold hover:underline" onClick={() => onOpen(s.id)}>{s.title}</button>
            <p className="min-w-0 break-words text-sm text-muted-foreground"><span className="lg:hidden">For: </span>{s.audience.text}</p>
            <p className="min-w-0 text-sm text-muted-foreground"><span className="lg:hidden">Closes: </span>{s.closesAt ? longDateTime(s.closesAt) : "Not set"}</p>
            <p className="min-w-0 text-sm tabular-nums"><span className="text-muted-foreground lg:hidden">Answered: </span>{s.counts ? hrSurveyAnsweredText(s.counts) : "Not open yet"}</p>
            <div><PromiseBadge anonymous={s.anonymous} /></div>
            <div><SurveyStateBadge state={s.state} /></div>
          </li>
        ))}
      </ul>
    </div>
  );
}
