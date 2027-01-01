/** The form of a survey that has not opened. Saving never publishes: that is its own button. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { HR_SURVEY_BREAKDOWN_LABELS, HR_SURVEY_SMALL_GROUP, hrSurveyBreakdowns, hrSurveyInputSchema, type HrSurveyBreakdown, type HrSurveyInput, type HrSurveyView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { fromLocalMoment, toLocalMoment } from "../../lib/local-moment";
import { runInBackground } from "../../lib/run-in-background";
import { HR_SURVEYS_KEY, hrSurveysApi } from "../../services/hr-surveys-api";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { AudienceField } from "../people/AudienceField";
import { HrToggleRow } from "../people/HrSupportSettingsShared";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Input } from "../ui/input";
import { RichComposer } from "../rich/RichComposer";
import { useAttachments } from "../rich/use-attachments";
import { newQuestion, QuestionEditor } from "./QuestionEditor";
import { SurveyPromise } from "./SurveyPromise";

type Options = Awaited<ReturnType<typeof hrSurveysApi.options>>;
interface Props {
  item: HrSurveyView | null;
  /** Hashtags used before, for suggestions. */
  tagChoices?: readonly string[];
  onClose: () => void;
  onSaved: (s: HrSurveyView) => void;
}

export function SurveyForm(props: Readonly<Props>) {
  const options = useQuery({ queryKey: [...HR_SURVEYS_KEY, "options"], queryFn: hrSurveysApi.options, retry: false });
  if (!options.data) {
    return (
      <HrSheetForm title={props.item ? "Edit survey" : "New survey"} onClose={props.onClose} onSubmit={() => undefined} saving={false} problem={null}>
        <Load q={options} fallback="The form could not be loaded.">{() => null}</Load>
      </HrSheetForm>
    );
  }
  return <Form {...props} options={options.data} />;
}

const DAYS_OPEN = 14;
function blank(anonymous: boolean): HrSurveyInput {
  const end = new Date();
  end.setDate(end.getDate() + DAYS_OPEN);
  end.setHours(18, 0, 0, 0);
  return { title: "", intro: "", questions: [newQuestion()], anonymous, breakdown: "NONE", audience: { kind: "ALL", ids: [] }, opensAt: null, closesAt: end.toISOString() };
}
const inputOf = (s: HrSurveyView): HrSurveyInput => ({ title: s.title, intro: s.intro, questions: s.questions, anonymous: s.anonymous, breakdown: s.breakdown, audience: { kind: s.audience.kind, ids: s.audience.ids }, opensAt: s.opensAt, closesAt: s.closesAt ?? "" });

function Form({ item, tagChoices = [], onClose, onSaved, options }: Readonly<Props & { options: Options }>) {
  const qc = useQueryClient();
  const [d, setD] = useState<HrSurveyInput>(() => (item ? inputOf(item) : blank(options.anonymousByDefault)));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrSurveyView>("Could not save. Try again.");
  const media = useAttachments("surveys", item?.media);
  const anonymous = useId();
  const set = (patch: Partial<HrSurveyInput>) => setD((now) => ({ ...now, ...patch }));
  const submit = () => {
    const held = media.blocked();
    if (held) return write.setProblem(held);
    const parsed = hrSurveyInputSchema.safeParse({ ...d, media: media.value() });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(
      () => (item ? hrSurveysApi.save(item.id, item.version, parsed.data) : hrSurveysApi.create(parsed.data)),
      (saved) => {
        runInBackground(qc.invalidateQueries({ queryKey: HR_SURVEYS_KEY }));
        onSaved(saved);
      }
    );
  };
  const scheduled = item?.state === "SCHEDULED";
  return (
    <HrSheetForm
      title={item ? "Edit survey" : "New survey"}
      description={scheduled ? "It opens on the day you chose. After that it can't be changed." : "It is saved as a draft. You publish it in the next step."}
      onClose={onClose}
      onSubmit={submit}
      saving={write.pending}
      problem={write.problem}
      action={scheduled ? "Save" : "Save draft"}
      hold={media.sending ? "Uploading..." : undefined}
    >
      <HrField label="Title" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
      <RichComposer
        area="surveys"
        media={media}
        errors={errors}
        textError={errors.intro}
        previewTitle={d.title}
        text={{ value: d.intro, onChange: (intro) => set({ intro }), label: "Introduction", help: "Say what you do with the answers. @ names a person, # adds a hashtag.", rows: 3, maxLength: 2000, saved: item?.people, tagChoices, mentionNote: d.audience.kind === "ALL" ? undefined : "only people in the audience are told. Saving checks this." }}
      />
      <HrToggleRow id={anonymous} label="Anonymous" hint="It can't be changed once the survey is open." checked={d.anonymous} onChange={(on) => set({ anonymous: on })} />
      <div className="grid min-w-0 gap-1.5">
        <p className="text-xs text-muted-foreground">People read this before the first question:</p>
        <SurveyPromise anonymous={d.anonymous} />
      </div>
      <QuestionEditor questions={d.questions} onChange={(questions) => set({ questions })} errors={errors} />
      <AudienceField value={d.audience} onChange={(audience) => set({ audience })} options={options} count={hrSurveysApi.count} error={errors["audience.ids"]} />
      <HrField label="Split the results" help={`Groups of fewer than ${HR_SURVEY_SMALL_GROUP} answers are put together. It can't be changed once the survey is open.`}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.breakdown} onChange={(e) => set({ breakdown: e.target.value as HrSurveyBreakdown })}>
            {hrSurveyBreakdowns.map((b) => <option key={b} value={b}>{HR_SURVEY_BREAKDOWN_LABELS[b]}</option>)}
          </select>
        )}
      </HrField>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <HrField label="Opens on" error={errors.opensAt} help="Empty: when you press Publish.">
          {(p) => <Input {...p} type="datetime-local" className="min-h-[44px]" value={toLocalMoment(d.opensAt)} onChange={(e) => set({ opensAt: fromLocalMoment(e.target.value) })} />}
        </HrField>
        <HrField label="Closes on" required error={errors.closesAt} help="Results show after this moment.">
          {(p) => <Input {...p} type="datetime-local" className="min-h-[44px]" value={toLocalMoment(d.closesAt)} onChange={(e) => set({ closesAt: fromLocalMoment(e.target.value) ?? "" })} />}
        </HrField>
      </div>
    </HrSheetForm>
  );
}
