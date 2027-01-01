/** The text field: "@" opens a list of people, "#" the hashtags used before. A mention stands as the name; the text keeps the id. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AtSign, Hash } from "lucide-react";
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";
import type { HrMentionChoices } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { addLabel, labelsOf, putSign, putWord, tagSuggestions, toField, toStored, typingAt, type Typing } from "../../lib/rich-text";
import { fileUrl } from "../../services/api";
import { hrMediaApi, type HrMediaArea } from "../../services/hr-media-api";
import { Avatar, AvatarFallback, AvatarImage } from "../ui/avatar";
import { Textarea } from "../ui/textarea";

export type Person = HrMentionChoices["items"][number];
export interface FieldHandle {
  /** From the toolbar: writes the sign at the caret, which opens the list. */
  start: (sign: "@" | "#") => void;
}
interface Choice {
  key: string;
  word: string;
  title: string;
  sub?: string | null;
  person?: Person;
}

interface Props {
  area: HrMediaArea;
  field: { id: string; "aria-invalid"?: true; "aria-describedby"?: string; "aria-required"?: "true" };
  value: string;
  onChange: (stored: string) => void;
  /** Already named in the stored text, and those picked since. */
  people: readonly { id: string; name: string }[];
  onPick: (p: Person) => void;
  onPasteFiles: (files: File[]) => void;
  tagChoices: readonly string[];
  rows: number;
  maxLength: number;
  ref?: Ref<FieldHandle>;
}

export function MentionField({ area, field, value, onChange, people, onPick, onPasteFiles, tagChoices, rows, maxLength, ref }: Readonly<Props>) {
  const [labels, setLabels] = useState(() => labelsOf(value, people));
  // A text that came from elsewhere (another wording, say) may name somebody the field has not seen.
  let known = labels;
  for (const [id, label] of labelsOf(value, people)) known = addLabel(known, id, label);
  const shown = toField(value, known);
  const box = useRef<HTMLTextAreaElement>(null);
  const caretTo = useRef<number | null>(null);
  const [typing, setTyping] = useState<Typing | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();

  const query = useDebouncedValue(typing?.kind === "PERSON" ? typing.query : "", 200);
  const found = useQuery({ queryKey: ["hr", area, "mention-people", query], queryFn: () => hrMediaApi.people(area, query), enabled: typing?.kind === "PERSON", staleTime: 60_000, placeholderData: keepPreviousData, retry: false });
  // While the next answer is on its way the list of before stays, narrowed to the names that still fit: Enter never picks a stranger to what is typed.
  const listed = found.isPlaceholderData ? found.data?.filter((p) => p.name.toLowerCase().includes((typing?.query ?? "").toLowerCase())) : found.data;
  const choices = choicesOf(typing, listed, tagChoices);
  const open = typing !== null && typing.from !== dismissed;
  const at = Math.min(active, Math.max(0, choices.length - 1));

  useLayoutEffect(() => {
    if (caretTo.current === null) return;
    box.current?.focus();
    box.current?.setSelectionRange(caretTo.current, caretTo.current);
    caretTo.current = null;
  });
  // Escape closes the list and nothing else. It is caught before the sheet around the form hears it.
  useEffect(() => {
    if (!open) return;
    const close = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      setDismissed(typing.from);
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [open, typing]);

  const look = (text: string, caret: number) => {
    const next = typingAt(text, caret, known);
    setTyping(next);
    if (next?.from !== typing?.from) setDismissed(null);
    if (next?.query !== typing?.query) setActive(0);
  };
  const write = (text: string, caret: number, nextLabels = known) => {
    caretTo.current = caret;
    setLabels(nextLabels);
    onChange(toStored(text, nextLabels));
  };
  useImperativeHandle(ref, () => ({
    start: (sign) => {
      const el = box.current;
      const next = putSign(shown, el?.selectionStart ?? shown.length, el?.selectionEnd ?? shown.length, sign);
      write(next.value, next.caret);
      setDismissed(null);
      setTyping(typingAt(next.value, next.caret, known));
    }
  }));
  const pick = (choice: Choice) => {
    if (!typing) return;
    const nextLabels = choice.person ? addLabel(known, choice.person.id, choice.person.name) : known;
    const word = choice.person ? `@${nextLabels.get(choice.person.id)!}` : choice.word;
    const next = putWord(shown, typing.from, typing.from + 1 + typing.query.length, word);
    if (choice.person) onPick(choice.person);
    setTyping(null);
    write(next.value, next.caret, nextLabels);
  };
  const keys = (e: KeyboardEvent) => {
    if (!open || choices.length === 0) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step !== undefined) {
      e.preventDefault();
      return setActive((at + step + choices.length) % choices.length);
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      pick(choices[at]!);
    }
  };
  return (
    <div className="grid min-w-0 gap-1">
      <Textarea
        {...field}
        ref={box}
        rows={rows}
        maxLength={maxLength}
        value={shown}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && choices.length > 0 ? `${listId}-${at}` : undefined}
        onChange={(e) => {
          setLabels(known);
          onChange(toStored(e.target.value, known));
          look(e.target.value, e.target.selectionStart);
        }}
        onSelect={(e) => look(e.currentTarget.value, e.currentTarget.selectionStart)}
        onBlur={() => setTyping(null)}
        onKeyDown={keys}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (files.length === 0) return;
          e.preventDefault();
          onPasteFiles(files);
        }}
      />
      {open && <Suggestions id={listId} kind={typing.kind} choices={choices} at={at} loading={typing.kind === "PERSON" && (found.isFetching || query !== typing.query)} failed={found.isError && typing.kind === "PERSON"} onPick={pick} />}
      <p className="sr-only" aria-live="polite">{open && choices.length > 0 ? `${choices.length} suggestions. Use the arrow keys and Enter.` : ""}</p>
    </div>
  );
}

function choicesOf(typing: Typing | null, people: readonly Person[] | undefined, tags: readonly string[]): Choice[] {
  if (!typing) return [];
  if (typing.kind === "TAG") return tagSuggestions(tags, typing.query).map((tag) => ({ key: tag, word: `#${tag}`, title: `#${tag}` }));
  return (people ?? []).slice(0, 8).map((p) => ({ key: p.id, word: p.name, title: p.name, sub: p.jobTitle, person: p }));
}

function emptyWords(kind: Typing["kind"], loading: boolean, failed: boolean): string {
  if (kind === "TAG") return "Go on typing. A hashtag has 2 letters or more.";
  if (failed) return "People could not be loaded. Try again.";
  return loading ? "Looking..." : "Nobody found.";
}

function Suggestions({ id, kind, choices, at, loading, failed, onPick }: Readonly<{ id: string; kind: Typing["kind"]; choices: Choice[]; at: number; loading: boolean; failed: boolean; onPick: (c: Choice) => void }>) {
  const Icon = kind === "PERSON" ? AtSign : Hash;
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-popover shadow-md">
      <ul id={id} role="listbox" aria-label={kind === "PERSON" ? "People to mention" : "Hashtags used before"} className="max-h-60 overflow-y-auto">
        {choices.map((c, i) => (
          // The keys are read in the field, which keeps the focus.
          <li key={c.key} id={`${id}-${i}`} role="option" aria-selected={i === at} className={`flex min-h-12 min-w-0 cursor-pointer items-center gap-3 px-3 py-1.5 hover:bg-muted ${i === at ? "bg-muted" : ""}`} onPointerDown={(e) => e.preventDefault()} onClick={() => onPick(c)}>
            {c.person ? (
              <Avatar className="h-8 w-8 shrink-0">
                {c.person.avatarUrl && <AvatarImage src={fileUrl(c.person.avatarUrl)} alt="" />}
                <AvatarFallback>{c.title.slice(0, 1)}</AvatarFallback>
              </Avatar>
            ) : (
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="grid min-w-0">
              <span className="break-words text-sm font-medium">{c.title}</span>
              {c.sub && <span className="break-words text-xs text-muted-foreground">{c.sub}</span>}
            </span>
          </li>
        ))}
      </ul>
      {choices.length === 0 && <p className="px-3 py-3 text-sm text-muted-foreground">{emptyWords(kind, loading, failed)}</p>}
    </div>
  );
}
