/** The editor of a text with media, mentions and hashtags, the same for announcements, surveys and lessons. */
import { AtSign, Eye, Film, Hash, ImagePlus, SquarePlay } from "lucide-react";
import { useId, useRef, useState, type DragEvent, type ReactNode } from "react";
import { HR_MEDIA_ACCEPT, HR_MEDIA_MAX, parseHrYoutubeLink, type HrMentionedPerson, type HrMentionedPersonCheck } from "@timesheet/shared";
import { MEDIA_LIMITS_TEXT, namedIn } from "../../lib/rich-text";
import type { HrMediaArea } from "../../services/hr-media-api";
import { PlainText } from "../announcements/PlainText";
import { HrField } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { AttachmentList } from "./AttachmentList";
import { MediaGallery } from "./MediaGallery";
import { MentionField, type FieldHandle, type Person } from "./MentionField";
import type { Rich } from "./RichText";
import { NotTold } from "./TagFilter";
import type { Attachments } from "./use-attachments";

export interface ComposerText {
  value: string;
  onChange: (stored: string) => void;
  label: string;
  required?: boolean;
  help?: string;
  rows: number;
  maxLength: number;
  /** Who the saved text names. */
  saved: readonly HrMentionedPersonCheck[] | undefined;
  tagChoices: readonly string[];
  /** Said about somebody picked now, whom nobody has checked yet. */
  mentionNote?: string;
}
interface Props {
  area: HrMediaArea;
  media: Attachments;
  text?: ComposerText;
  /** What a save said, by field. "body" and the like come from `textError`. */
  errors: Readonly<Record<string, string>>;
  textError?: string;
  previewTitle: string;
  /** For a text that is drawn in another way than a plain one. */
  renderText?: (text: string, rich: Rich) => ReactNode;
}

const TOOL = "min-h-12 gap-1.5";

export function RichComposer({ area, media, text, errors, textError, previewTitle, renderText }: Readonly<Props>) {
  const field = useRef<FieldHandle>(null);
  const [picked, setPicked] = useState<Person[]>([]);
  const [link, setLink] = useState(false);
  const [over, setOver] = useState(false);
  const people: HrMentionedPerson[] = [...(text?.saved ?? []), ...picked.map((p) => ({ id: p.id, name: p.name, avatarUrl: p.avatarUrl, left: false }))];
  const full = media.items.length >= HR_MEDIA_MAX;
  const files = (e: DragEvent) => e.dataTransfer.types.includes("Files");
  const keep = (person: Person) => setPicked((list) => [...list.filter((x) => x.id !== person.id), person]);
  return (
    <div
      className={`grid min-w-0 gap-2 rounded-lg ${over ? "outline-2 outline-dashed outline-offset-4 outline-primary" : ""}`}
      onDragOver={(e) => { if (files(e)) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
      onDrop={(e) => {
        if (!files(e)) return;
        e.preventDefault();
        setOver(false);
        media.add([...e.dataTransfer.files]);
      }}
    >
      {text && (
        <HrField label={text.label} required={text.required} error={textError} help={text.help}>
          {(p) => <MentionField ref={field} area={area} field={p} value={text.value} onChange={text.onChange} people={people} onPick={keep} onPasteFiles={media.add} tagChoices={text.tagChoices} rows={text.rows} maxLength={text.maxLength} />}
        </HrField>
      )}
      <div role="toolbar" aria-label={text ? `Add to the ${text.label.toLowerCase()}` : "Add media"} className="flex min-w-0 flex-wrap gap-1.5">
        <FileButton label="Photo or GIF" icon={ImagePlus} accept={HR_MEDIA_ACCEPT.IMAGE} disabled={full} onFiles={media.add} />
        <FileButton label="Video" icon={Film} accept={HR_MEDIA_ACCEPT.VIDEO} disabled={full} onFiles={media.add} />
        <Button type="button" variant="outline" className={TOOL} disabled={full} aria-expanded={link} onClick={() => setLink(!link)}><SquarePlay className="h-4 w-4" aria-hidden="true" />YouTube</Button>
        {text && <Button type="button" variant="outline" className={TOOL} onClick={() => field.current?.start("@")}><AtSign className="h-4 w-4" aria-hidden="true" />Mention</Button>}
        {text && <Button type="button" variant="outline" className={TOOL} onClick={() => field.current?.start("#")}><Hash className="h-4 w-4" aria-hidden="true" />Hashtag</Button>}
      </div>
      <p className="text-xs text-muted-foreground">{`Up to ${HR_MEDIA_MAX}. ${MEDIA_LIMITS_TEXT} You can also drop files here${text ? " or paste a picture" : ""}.`}</p>
      <p className="text-xs text-muted-foreground">The place that a phone wrote into a picture or video is removed. Some action cameras and drones record it in a way that stays.</p>
      {link && !full && <YoutubeAdd onAdd={media.addYoutube} onDone={() => setLink(false)} />}
      {media.refused.map((problem) => <p key={problem} role="alert" className="break-words text-sm text-destructive">{problem}</p>)}
      {errors.media && <p role="alert" className="text-sm text-destructive">{errors.media}</p>}
      <AttachmentList media={media} errors={errors} />
      <p className="sr-only" aria-live="polite">{media.said}</p>
      {text && <Mentioned text={text} picked={picked} />}
      <Preview title={previewTitle} media={media} body={text?.value ?? ""} people={people} renderText={renderText} />
    </div>
  );
}

function FileButton({ label, icon: Icon, accept, disabled, onFiles }: Readonly<{ label: string; icon: typeof Film; accept: readonly string[]; disabled: boolean; onFiles: (files: File[]) => void }>) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type="button" variant="outline" className={TOOL} disabled={disabled} onClick={() => input.current?.click()}><Icon className="h-4 w-4" aria-hidden="true" />{label}</Button>
      <input
        ref={input}
        type="file"
        hidden
        multiple
        accept={accept.join(",")}
        aria-label={`Choose: ${label}`}
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          // The same file can be chosen again.
          e.target.value = "";
        }}
      />
    </>
  );
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
function YoutubeAdd({ onAdd, onDone }: Readonly<{ onAdd: (link: string) => string | null; onDone: () => void }>) {
  const id = useId();
  const [value, setValue] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const video = parseHrYoutubeLink(value);
  const add = () => {
    const refused = onAdd(value);
    setProblem(refused);
    if (refused === null) onDone();
  };
  return (
    <div className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
      <label htmlFor={id} className="text-sm font-medium">Link of a YouTube video</label>
      <Input
        id={id}
        type="url"
        inputMode="url"
        autoFocus
        className="min-h-12"
        maxLength={500}
        placeholder="https://youtu.be/..."
        value={value}
        onChange={(e) => { setValue(e.target.value); setProblem(null); }}
        // Enter adds the video; it must not save the whole form.
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
      />
      {video && (
        <div className="flex min-w-0 items-center gap-3 rounded-md bg-muted p-2">
          <span className="grid h-12 w-16 shrink-0 place-items-center rounded-md bg-red-700 text-white"><SquarePlay className="h-5 w-5" aria-hidden="true" /></span>
          <p className="min-w-0 break-words text-sm">{`YouTube video ${video.youtubeId}`}{video.startSeconds > 0 ? `, from ${clock(video.startSeconds)}` : ""}</p>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className="min-h-12" disabled={value.trim() === ""} onClick={add}>Add video</Button>
        <Button type="button" variant="ghost" className="min-h-12" onClick={onDone}>Close</Button>
      </div>
    </div>
  );
}

/** What saving will say about the people named. */
function Mentioned({ text, picked }: Readonly<{ text: ComposerText; picked: readonly Person[] }>) {
  const named = new Set(namedIn(text.value));
  const fresh = picked.filter((p) => named.has(p.id) && !text.saved?.some((s) => s.id === p.id));
  return (
    <>
      <NotTold people={text.saved?.filter((p) => named.has(p.id))} />
      {text.mentionNote && fresh.length > 0 && <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">{`${fresh.map((p) => p.name).join(", ")}: ${text.mentionNote}`}</p>}
    </>
  );
}

const WIDTHS = [["phone", "Phone"], ["wide", "Wide"]] as const;
function Preview({ title, media, body, people, renderText }: Readonly<{ title: string; media: Attachments; body: string; people: HrMentionedPerson[]; renderText?: Props["renderText"] }>) {
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState<(typeof WIDTHS)[number][0]>("phone");
  const rich: Rich = { people };
  return (
    <div className="grid min-w-0 gap-2">
      <Button type="button" variant="outline" className={`${TOOL} justify-self-start`} aria-expanded={open} onClick={() => setOpen(!open)}><Eye className="h-4 w-4" aria-hidden="true" />{open ? "Hide preview" : "Preview"}</Button>
      {open && (
        <div className="grid min-w-0 gap-2">
          <div role="group" aria-label="Size of the preview" className="flex gap-1">
            {WIDTHS.map(([key, label]) => <Button key={key} type="button" variant={width === key ? "default" : "outline"} aria-pressed={width === key} className="min-h-12" onClick={() => setWidth(key)}>{label}</Button>)}
          </div>
          <section aria-label="Preview as the reader sees it" className={`mx-auto grid w-full min-w-0 content-start gap-3 bg-card p-3 ${width === "phone" ? "max-w-[22.5rem] rounded-[1.75rem] border-4 border-foreground/80 py-5" : "rounded-xl border border-border"}`}>
            <h3 className="break-words text-base font-semibold">{title || "Title"}</h3>
            <MediaGallery media={media.views} />
            {body.trim() !== "" && (renderText ? renderText(body, rich) : <PlainText text={body} rich={rich} />)}
          </section>
        </div>
      )}
    </div>
  );
}
