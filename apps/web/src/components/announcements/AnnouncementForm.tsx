/** The form of an announcement, new or changed. Saving never publishes: that is its own button on the page of the announcement. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  HR_ANNOUNCEMENT_AI_NOTE,
  HR_ANNOUNCEMENT_BODY_MAX,
  HR_ANNOUNCEMENT_TITLE_MAX,
  HR_ANNOUNCEMENT_TONE_LABELS,
  hrAnnouncementInputSchema,
  hrAnnouncementTones,
  type HrAnnouncementInput,
  type HrAnnouncementTone,
  type HrAnnouncementView
} from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { fromLocalMoment, toLocalMoment } from "../../lib/local-moment";
import { runInBackground } from "../../lib/run-in-background";
import { HR_ANNOUNCEMENTS_KEY, hrAnnouncementsApi } from "../../services/hr-announcements-api";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { AudienceField } from "../people/AudienceField";
import { HrToggleRow } from "../people/HrSupportSettingsShared";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { PlainText } from "./PlainText";
import { SupportAiCard } from "../support/support-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RichComposer } from "../rich/RichComposer";
import type { Rich } from "../rich/RichText";
import { useAttachments } from "../rich/use-attachments";

type Options = Awaited<ReturnType<typeof hrAnnouncementsApi.options>>;
interface Props {
  item: HrAnnouncementView | null;
  aiHelp: boolean;
  /** Hashtags used before, for suggestions. */
  tagChoices?: readonly string[];
  onClose: () => void;
  onSaved: (a: HrAnnouncementView) => void;
}

export function AnnouncementForm(props: Readonly<Props>) {
  const options = useQuery({ queryKey: [...HR_ANNOUNCEMENTS_KEY, "options"], queryFn: hrAnnouncementsApi.options, retry: false });
  if (!options.data) {
    return (
      <HrSheetForm title={props.item ? "Edit announcement" : "New announcement"} onClose={props.onClose} onSubmit={() => undefined} saving={false} problem={null}>
        <Load q={options} fallback="The form could not be loaded.">{() => null}</Load>
      </HrSheetForm>
    );
  }
  return <Form {...props} options={options.data} />;
}

const blank = (emailByDefault: boolean): HrAnnouncementInput => ({ title: "", body: "", audience: { kind: "ALL", ids: [] }, needsConfirm: false, sendEmail: emailByDefault, publishAt: null, expiresAt: null });
const inputOf = (a: HrAnnouncementView): HrAnnouncementInput => ({ title: a.title, body: a.body, audience: { kind: a.audience.kind, ids: a.audience.ids }, needsConfirm: a.needsConfirm, sendEmail: a.sendEmail, publishAt: a.publishAt, expiresAt: a.expiresAt });

function Form({ item, aiHelp, tagChoices = [], onClose, onSaved, options }: Readonly<Props & { options: Options }>) {
  const qc = useQueryClient();
  const [d, setD] = useState<HrAnnouncementInput>(() => (item ? inputOf(item) : blank(options.emailByDefault)));
  const [askAgain, setAskAgain] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrAnnouncementView>("Could not save. Try again.");
  const media = useAttachments("announcements", item?.media);
  const ids = { confirm: useId(), email: useId(), again: useId() };
  const set = (patch: Partial<HrAnnouncementInput>) => setD((now) => ({ ...now, ...patch }));
  const live = item?.state === "LIVE";
  const published = live || item?.state === "SCHEDULED";
  const submit = () => {
    const held = media.blocked();
    if (held) return write.setProblem(held);
    const parsed = hrAnnouncementInputSchema.safeParse({ ...d, media: media.value() });
    setErrors(parsed.success ? {} : fieldErrors(parsed.error.issues));
    if (!parsed.success) return write.setProblem("Check the marked fields.");
    write.run(
      () => (item ? hrAnnouncementsApi.save(item.id, { version: item.version, announcement: parsed.data, askAgain }) : hrAnnouncementsApi.create(parsed.data)),
      (saved) => {
        runInBackground(qc.invalidateQueries({ queryKey: HR_ANNOUNCEMENTS_KEY }));
        onSaved(saved);
      }
    );
  };
  return (
    <HrSheetForm
      title={item ? "Edit announcement" : "New announcement"}
      description={published ? "It is published: people see your change at once." : "It is saved as a draft. You publish it in the next step."}
      onClose={onClose}
      onSubmit={submit}
      saving={write.pending}
      problem={write.problem}
      action={published ? "Save" : "Save draft"}
      hold={media.sending ? "Uploading..." : undefined}
    >
      <HrField label="Title" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={HR_ANNOUNCEMENT_TITLE_MAX} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
      <RichComposer
        area="announcements"
        media={media}
        errors={errors}
        textError={errors.body}
        previewTitle={d.title}
        text={{ value: d.body, onChange: (body) => set({ body }), label: "Text", required: true, help: "Line breaks stay. A web address becomes a link. @ names a person, # adds a hashtag.", rows: 9, maxLength: HR_ANNOUNCEMENT_BODY_MAX, saved: item?.people, tagChoices, mentionNote: d.audience.kind === "ALL" ? undefined : "only people in the audience are told. Saving checks this." }}
      />
      {aiHelp && <Wording body={d.body} rich={{ people: item?.people ?? [] }} onUse={(body) => set({ body })} />}
      <AudienceField value={d.audience} onChange={(audience) => set({ audience })} options={options} count={hrAnnouncementsApi.count} error={errors["audience.ids"]} />
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <HrField label="Publish on" error={errors.publishAt} help={live ? "It has started." : "Empty: when you press Publish."}>
          {(p) => <Input {...p} type="datetime-local" className="min-h-[44px]" disabled={live} value={toLocalMoment(d.publishAt)} onChange={(e) => set({ publishAt: fromLocalMoment(e.target.value) })} />}
        </HrField>
        <HrField label="Hide after" error={errors.expiresAt} help="Empty: it stays until you withdraw it.">
          {(p) => <Input {...p} type="datetime-local" className="min-h-[44px]" value={toLocalMoment(d.expiresAt)} onChange={(e) => set({ expiresAt: fromLocalMoment(e.target.value) })} />}
        </HrField>
      </div>
      <HrToggleRow id={ids.confirm} label="Ask people to confirm that they have read it" hint="Reminders go to those who have not, as set in Workspace settings." checked={d.needsConfirm} onChange={(needsConfirm) => set({ needsConfirm })} />
      <HrToggleRow id={ids.email} label="Also send an email" hint="It names the title and links to the page. The notice in the app always goes out." checked={d.sendEmail} onChange={(sendEmail) => set({ sendEmail })} />
      {published && d.needsConfirm && <HrToggleRow id={ids.again} label="Ask everybody to confirm again" hint="For a change that matters. Everybody gets a new message, also those who confirmed the old text." checked={askAgain} onChange={setAskAgain} />}
    </HrSheetForm>
  );
}

/** Another wording of what stands in the field. Nothing changes until the person takes it over. */
function Wording({ body, rich, onUse }: Readonly<{ body: string; rich: Rich; onUse: (text: string) => void }>) {
  const [text, setText] = useState<string | null>(null);
  const ask = useHrWrite<string>("No other wording could be written. Try again.");
  const run = (tone: HrAnnouncementTone) => ask.run(() => hrAnnouncementsApi.reword(body.trim(), tone), setText);
  return (
    <SupportAiCard
      title="Help with the wording"
      source={text === null ? undefined : HR_ANNOUNCEMENT_AI_NOTE}
      actions={
        text === null ? (
          hrAnnouncementTones.map((tone) => <Button key={tone} type="button" variant="outline" className="min-h-[44px]" disabled={ask.pending || body.trim() === ""} onClick={() => run(tone)}>{HR_ANNOUNCEMENT_TONE_LABELS[tone]}</Button>)
        ) : (
          <>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { onUse(text); setText(null); }}>Use this text</Button>
            <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setText(null)}>Keep mine</Button>
          </>
        )
      }
    >
      <div aria-live="polite">
        {ask.pending && <p className="text-sm text-muted-foreground">Writing...</p>}
        {text !== null && <PlainText text={text} rich={rich} />}
        {text === null && !ask.pending && <p className="text-sm text-muted-foreground">Write your text first. AI words it differently and adds nothing.</p>}
      </div>
      {ask.problem && <p role="alert" className="text-sm text-destructive">{ask.problem}</p>}
    </SupportAiCard>
  );
}
