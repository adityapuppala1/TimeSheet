/**
 * WHAT: where a message is written. Enter sends and Shift+Enter starts a new line; inside a list or code, Enter adds a line and
 * Ctrl+Enter sends. The draft is saved on the server after a pause, and never in the browser's storage. An unsent reply in a thread
 * is kept in memory only (lib/buddy/thread-drafts.ts).
 */
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { AtSign, Bold, Code, Italic, Link2, List, ListChecks, ListOrdered, Plus, Quote, SendHorizontal, Smile, Sticker, Strikethrough, Type, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BUDDY_CHAT_LIMITS, BUDDY_EVERYONE, BUDDY_FILE_TYPES, BUDDY_LIMITS, type BuddyMessageView, type BuddyStickerId } from "@timesheet/shared";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { takeBoxFocus, useBoxFocus, wantBoxFocus } from "../../lib/buddy/box-focus";
import { edit, saveDraft, send, typing } from "../../lib/buddy/engine";
import { fileProblemOf, sayError } from "../../lib/buddy/errors";
import { nameOf } from "../../lib/buddy/format";
import { useBuddy } from "../../lib/buddy/store";
import { keepThreadDraft, threadDraft } from "../../lib/buddy/thread-drafts";
import { runInBackground } from "../../lib/run-in-background";
import { safeBuddyHtml } from "../../lib/safe-html";
import { holdUploads, refuseUploads, restoreUploads, sameBox, takeUploads, useUploads, type UploadItem } from "../../lib/buddy/uploads";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { mentionExtension, type MentionCandidate } from "../ui/mention-suggestion";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { ImproveButton, ImproveLine, useImprove } from "./ai/ImproveText";
import { useAiCan } from "./ai/use-ask";
import { EmojiPicker } from "./EmojiPicker";
import { PhoneComposerRow } from "../phone/chat/PhoneComposerRow";
import { usePhoneFrame } from "../../lib/phone-look";
import { AttachTray, useAdd, useBox } from "./files/AttachTray";
import { IconButton } from "./parts";
import { StickerPicker } from "./stickers/StickerPicker";

const DRAFT_PAUSE_MS = 1500;
/** What the file chooser offers first. */
const ACCEPT = Object.keys(BUDDY_FILE_TYPES).map((ending) => `.${ending}`).join(",");
const MEMBER_PAGES = 3;

/** The HTML to send, without the empty lines left at the end. */
export function messageHtml(editor: { getHTML: () => string; getText: () => string }): string {
  if (!editor.getText().trim()) return "";
  return editor.getHTML().replace(/(<p>(\s|<br[^>]*>)*<\/p>)+$/g, "");
}

/** What the box starts with: the message being edited, or the saved draft. */
const startText = (editing: BuddyMessageView | null | undefined, draft: string | undefined) => safeBuddyHtml(editing ? editing.html : draft).__html;

export interface ComposerProps {
  chatId: number;
  placeholder: string;
  threadSeq?: number;
  replyTo?: BuddyMessageView | null;
  editing?: BuddyMessageView | null;
  /** The reply or the edit is over. */
  onDone?: () => void;
}

/** The people who can be mentioned here, asked for once the box is used. */
function useMentions(chatId: number) {
  const candidates = useRef<MentionCandidate[]>([]);
  /** The member count the list was made for: asked again when somebody joins or leaves. */
  const asked = useRef<number | null | undefined>(undefined);
  return {
    candidates,
    // The editor keeps the first version of this, so it reads the chat at the moment of use.
    load: () => {
      const view = useBuddy.getState().views[chatId];
      if (!view || asked.current === view.memberCount) return;
      asked.current = view.memberCount;
      const meId = useBuddy.getState().meId;
      const everyone = view.can.mentionEveryone ? [{ id: BUDDY_EVERYONE, label: "everyone" }] : [];
      if (view.kind === "DIRECT") {
        candidates.current = view.otherId ? [{ id: view.otherId, label: view.name }] : [];
        return;
      }
      // Those already known at once, so a quick "@" finds somebody; then the member list.
      candidates.current = [...everyone, ...view.people.filter((p) => p.id !== meId && p.active).map((p) => ({ id: p.id, label: p.name }))];
      runInBackground(
        (async () => {
          const found: MentionCandidate[] = [];
          for (let page = 1; page <= MEMBER_PAGES; page++) {
            const answer = await buddyChatApi.members(chatId, "", page);
            found.push(...answer.members.filter((m) => m.person.id !== meId && m.person.active).map((m) => ({ id: m.person.id, label: m.person.name })));
            if (!answer.more) break;
          }
          candidates.current = [...everyone, ...found];
        })()
      );
    }
  };
}

function Toolbar({ editor, onLink }: Readonly<{ editor: Editor; onLink: () => void }>) {
  const marks = [
    { icon: Bold, label: "Bold", on: "bold", run: () => editor.chain().focus().toggleBold().run() },
    { icon: Italic, label: "Italic", on: "italic", run: () => editor.chain().focus().toggleItalic().run() },
    { icon: Strikethrough, label: "Strike through", on: "strike", run: () => editor.chain().focus().toggleStrike().run() },
    { icon: List, label: "List", on: "bulletList", run: () => editor.chain().focus().toggleBulletList().run() },
    { icon: ListOrdered, label: "Numbered list", on: "orderedList", run: () => editor.chain().focus().toggleOrderedList().run() },
    { icon: ListChecks, label: "Checklist", on: "taskList", run: () => editor.chain().focus().toggleTaskList().run() },
    { icon: Quote, label: "Quote", on: "blockquote", run: () => editor.chain().focus().toggleBlockquote().run() },
    { icon: Code, label: "Code", on: "code", run: () => editor.chain().focus().toggleCode().run() }
  ];
  return (
    <div role="toolbar" aria-label="Text style" className="flex flex-wrap border-b border-border px-1">
      {marks.map((m) => (
        <IconButton key={m.on} icon={m.icon} label={m.label} aria-pressed={editor.isActive(m.on)} onMouseDown={(e) => e.preventDefault()} onClick={m.run} />
      ))}
      <IconButton icon={Link2} label="Link" aria-pressed={editor.isActive("link")} onClick={onLink} />
    </div>
  );
}

function LinkRow({ editor, onClose }: Readonly<{ editor: Editor; onClose: () => void }>) {
  const [url, setUrl] = useState<string>(() => (editor.getAttributes("link").href as string | undefined) ?? "");
  const apply = () => {
    const value = url.trim();
    const href = value && !/^(https?:|mailto:)/i.test(value) ? `https://${value}` : value;
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!href) chain.unsetLink().run();
    else if (editor.state.selection.empty && !editor.isActive("link")) editor.chain().focus().insertContent({ type: "text", text: value, marks: [{ type: "link", attrs: { href } }] }).run();
    else chain.setLink({ href }).run();
    onClose();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border p-2">
      <Input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } if (e.key === "Escape") onClose(); }} aria-label="Link address" placeholder="https://example.com" className="h-[44px] min-w-0 flex-1" />
      <Button type="button" onClick={apply}>Add link</Button>
      <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
    </div>
  );
}

export function Composer({ chatId, placeholder, threadSeq, replyTo, editing, onDone }: Readonly<ComposerProps>) {
  const people = useBuddy((s) => s.people);
  const meId = useBuddy((s) => s.meId);
  const draft = useBuddy((s) => s.views[chatId]?.draft);
  const max = useBuddy((s) => s.status?.limits?.messageMaxChars) ?? BUDDY_LIMITS.messageMaxChars;
  const mentions = useMentions(chatId);
  const [length, setLength] = useState(0);
  const [styles, setStyles] = useState(false);
  const [linking, setLinking] = useState(false);
  const [emoji, setEmoji] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const phone = usePhoneFrame();
  const stickers = useBuddy((s) => Boolean(s.status?.can.stickers)) && !editing;
  const [problem, setProblem] = useState("");
  const [saving, setSaving] = useState(false);
  const keepsDraft = !threadSeq && !editing;
  // An edit changes words only.
  const attaches = useBuddy((s) => Boolean(s.status?.can.sendFiles)) && !editing;
  const box = useBox(chatId, threadSeq ?? 0);
  const files = attaches ? box : [];
  const busy = saving || files.some((f) => f.sending);
  const add = useAdd(chatId, threadSeq ?? 0);
  const picker = useRef<HTMLInputElement>(null);
  const pasteRef = useRef<(data: DataTransfer | null) => boolean>(() => false);
  useEffect(() => {
    pasteRef.current = (data) => {
      // Text copied from a document comes with a picture of itself: the text is what was meant then.
      if (!attaches || !data?.files.length || data.getData("text/plain")) return false;
      add(data.files);
      return true;
    };
  });
  useEffect(() => {
    if (attaches) runInBackground(restoreUploads(chatId, threadSeq ?? 0));
  }, [attaches, chatId, threadSeq]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const unsaved = useRef<string | null>(null);
  const submitRef = useRef<() => void>(() => {});
  const whole = useRef<HTMLDivElement>(null);
  /** This box goes away with the edit: the one for a new message gets the focus, unless it is somewhere else already. */
  const endEdit = () => {
    const at = document.activeElement;
    if (!at || at === document.body || whole.current?.contains(at)) wantBoxFocus(chatId, threadSeq);
    onDone?.();
  };
  const doneRef = useRef(onDone);
  const modeRef = useRef({ keepsDraft, active: Boolean(replyTo || editing) });
  useEffect(() => {
    doneRef.current = editing ? endEdit : onDone;
    modeRef.current = { keepsDraft, active: Boolean(replyTo || editing) };
  });

  const flushDraft = useCallback(() => {
    clearTimeout(timer.current);
    if (unsaved.current === null) return;
    const html = unsaved.current;
    unsaved.current = null;
    runInBackground(saveDraft(chatId, html));
  }, [chatId]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, horizontalRule: false, underline: false, link: { openOnClick: false, HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } } }),
      TaskList,
      TaskItem.configure({ a11y: { checkboxLabel: (_node, checked) => (checked ? "Done" : "Not done") } }),
      Placeholder.configure({ placeholder }),
      mentionExtension(() => mentions.candidates.current)
    ],
    content: startText(editing, threadSeq ? threadDraft(chatId, threadSeq) : draft?.html),
    editorProps: {
      attributes: { class: "tiptap buddy-text min-h-[44px] px-3 py-2.5 focus:outline-hidden", role: "textbox", "aria-multiline": "true", "aria-label": placeholder },
      handlePaste: (_view, event) => pasteRef.current(event.clipboardData),
      handleKeyDown: (view, event) => {
        if (event.key === "Escape" && modeRef.current.active && !document.querySelector("[data-mention-list]")) {
          doneRef.current?.();
          return true;
        }
        if (event.key !== "Enter" || event.shiftKey || event.isComposing) return false;
        // The list of people to mention takes Enter for itself.
        if (document.querySelector("[data-mention-list]")) return false;
        const { $from } = view.state.selection;
        let inBlock = false;
        for (let depth = $from.depth; depth > 0; depth--) if (["listItem", "taskItem", "codeBlock"].includes($from.node(depth).type.name)) inBlock = true;
        if (inBlock && !event.ctrlKey && !event.metaKey) return false;
        event.preventDefault();
        submitRef.current();
        return true;
      }
    },
    onFocus: () => mentions.load(),
    onUpdate: ({ editor: now }) => {
      setLength(now.getText().length);
      setProblem("");
      if (!now.isEmpty && !editing) typing(chatId);
      const html = messageHtml(now);
      if (threadSeq && !editing) keepThreadDraft(chatId, threadSeq, html);
      if (!modeRef.current.keepsDraft) return;
      unsaved.current = html.length > BUDDY_CHAT_LIMITS.htmlMax ? null : html;
      clearTimeout(timer.current);
      timer.current = setTimeout(flushDraft, DRAFT_PAUSE_MS);
    }
  });

  const improve = useImprove(editor);
  const { improveText } = useAiCan();

  useEffect(() => flushDraft, [flushDraft]);
  useEffect(() => {
    if (editor && !editor.isDestroyed) setLength(editor.getText().length);
  }, [editor]);
  // A draft written on another device, while nothing is being typed here.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !keepsDraft || editor.isFocused || unsaved.current !== null) return;
    const next = safeBuddyHtml(draft?.html).__html;
    if (next !== messageHtml(editor)) editor.commands.setContent(next, { emitUpdate: false });
  }, [draft?.updatedAt, draft?.html, editor, keepsDraft]);
  // Choosing "Reply" or "Edit" puts you in the box.
  useEffect(() => {
    if ((replyTo || editing) && editor && !editor.isDestroyed) editor.commands.focus("end");
  }, [replyTo, editing, editor]);
  const focusWanted = useBoxFocus((s) => s.wanted);
  useEffect(() => {
    if (focusWanted && !editing && editor && !editor.isDestroyed && takeBoxFocus(chatId, threadSeq)) editor.commands.focus("end");
  }, [focusWanted, editing, editor, chatId, threadSeq]);

  /** After it went: the box is empty again. Also when this box is gone by then, what it saved must not come back. */
  const emptied = () => {
    setProblem("");
    improve.drop();
    if (threadSeq) keepThreadDraft(chatId, threadSeq, "");
    else {
      unsaved.current = "";
      flushDraft();
    }
    if (!editor || editor.isDestroyed) return;
    editor.commands.clearContent();
    setLength(0);
    doneRef.current?.();
  };

  /** With files the box keeps the message until the server has taken it, or said why not. */
  const sendWithFiles = (html: string, going: UploadItem[]) => {
    const keys = going.map((f) => f.key);
    setSaving(true);
    setProblem("");
    editor!.setEditable(false, false);
    holdUploads(keys, true);
    send(chatId, html, { replyToSeq: replyTo?.seq, threadSeq, files: going.map((f) => ({ id: f.id!, name: f.name, kind: f.kind, bytes: f.bytes })) }, (outcome) => {
      setSaving(false);
      if (!editor!.isDestroyed) editor!.setEditable(true, false);
      if (outcome.kind === "refused") {
        holdUploads(keys, false);
        const why = fileProblemOf(outcome.error);
        if (why) refuseUploads(keys, why);
        setProblem(sayError(outcome.error));
        return;
      }
      takeUploads(keys);
      emptied();
    });
  };

  const submit = () => {
    if (!editor || editor.isDestroyed || busy || improve.busy) return;
    const html = messageHtml(editor);
    // Read at this moment: a drop may have come since the last draw.
    const going = attaches ? useUploads.getState().items.filter(sameBox(chatId, threadSeq ?? 0)) : [];
    if (!html && !going.length) return;
    if (going.some((f) => ["refused", "failed", "expired"].includes(f.state))) {
      setProblem("Remove the files that can't be sent first.");
      return;
    }
    if (going.some((f) => f.state !== "checking" && f.state !== "clean")) {
      setProblem("Wait until the files are uploaded, or remove them.");
      return;
    }
    if (editor.getText().trim().length > max || html.length > BUDDY_CHAT_LIMITS.htmlMax) {
      setProblem(`This message is too long. Use ${max.toLocaleString()} characters or fewer.`);
      return;
    }
    if (editing) {
      setSaving(true);
      runInBackground(
        edit(chatId, editing.seq, html).then(
          () => doneRef.current?.(),
          (error: unknown) => {
            setProblem(sayError(error, "The change was not saved."));
            // "Save changes" was disabled meanwhile and lost it.
            if (!editor.isDestroyed && document.activeElement === document.body) editor.commands.focus();
          }
        ).finally(() => setSaving(false))
      );
      return;
    }
    if (going.length) return sendWithFiles(html, going);
    send(chatId, html, { replyToSeq: replyTo?.seq, threadSeq });
    emptied();
  };
  useEffect(() => {
    submitRef.current = submit;
  });

  /** Goes at once, and what is written stays in the box. */
  const sendSticker = (sticker: BuddyStickerId) => {
    setChoosing(false);
    send(chatId, "", { sticker, replyToSeq: replyTo?.seq, threadSeq });
    onDone?.();
  };

  if (!editor) return <div className="h-[104px]" />;
  const quoted = editing ?? replyTo;
  const quotedTitle = editing ? "Editing your message" : `Replying to ${nameOf(people, replyTo?.senderId ?? null, meId)}`;
  const words = (
    <div className="max-h-[min(160px,calc(var(--chat-h,100dvh)*0.3))] overflow-y-auto">
      <EditorContent editor={editor} />
    </div>
  );
  const tools = (
    <>
      {attaches && (
        <>
          <input ref={picker} type="file" multiple accept={ACCEPT} className="hidden" tabIndex={-1} aria-hidden="true" data-file-input onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
          <IconButton icon={Plus} label="Add a file" onClick={() => picker.current?.click()} />
        </>
      )}
      <IconButton icon={Type} label="Text style" aria-pressed={styles} onClick={() => setStyles(!styles)} />
      <Popover open={emoji && !improve.busy} onOpenChange={setEmoji}>
        <PopoverTrigger asChild>
          <IconButton icon={Smile} label="Emoji" disabled={improve.busy} />
        </PopoverTrigger>
        <PopoverContent data-buddy-layer collisionPadding={8} className="w-[min(340px,calc(100vw-2rem))] p-2" align="start" side="top" onCloseAutoFocus={(e) => { e.preventDefault(); editor.commands.focus(); }}>
          <EmojiPicker onPick={(value) => { editor.chain().focus().insertContent({ type: "text", text: value }).run(); setEmoji(false); }} />
        </PopoverContent>
      </Popover>
      {stickers && (
        <Popover open={choosing} onOpenChange={setChoosing}>
          <PopoverTrigger asChild>
            <IconButton icon={Sticker} label="Stickers" />
          </PopoverTrigger>
          <PopoverContent data-buddy-layer collisionPadding={8} className="w-[min(340px,calc(100vw-2rem))] p-2" align="start" side="top" onCloseAutoFocus={(e) => { e.preventDefault(); editor.commands.focus(); }}>
            <StickerPicker onPick={sendSticker} />
          </PopoverContent>
        </Popover>
      )}
      <IconButton icon={AtSign} label="Mention someone" disabled={improve.busy} onClick={() => { mentions.load(); const before = editor.state.doc.textBetween(Math.max(0, editor.state.selection.from - 1), editor.state.selection.from); editor.chain().focus().insertContent(before && before !== " " ? " @" : "@").run(); }} />
      {improveText && <ImproveButton editor={editor} improve={improve} disabled={busy} />}
    </>
  );
  const counter = (
    <span className={cn("ml-auto px-1 text-xs tabular-nums", length > max ? "font-semibold text-destructive-ink" : "text-muted-foreground")} aria-live="polite">
      {length > max * 0.9 ? `${length.toLocaleString()} of ${max.toLocaleString()}` : ""}
    </span>
  );
  const sendButton = (
    <IconButton icon={SendHorizontal} label={editing ? "Save changes" : "Send"} solid disabled={busy || improve.busy || (length === 0 && files.length === 0) || length > max} onClick={submit} />
  );
  return (
    <div ref={whole} className="border-t border-border bg-card px-2 py-2 sm:px-3" data-composer>
      <div className={phone ? undefined : "rounded-xl border border-input bg-background focus-within:border-primary"}>
        {quoted && (
          <div className="flex items-center gap-2 border-b border-border pl-3 text-sm">
            <span className="min-w-0 flex-1 truncate">{quotedTitle}</span>
            <IconButton icon={X} label={editing ? "Stop editing" : "Cancel reply"} onClick={() => (editing ? endEdit() : onDone?.())} />
          </div>
        )}
        {styles && !improve.busy && <Toolbar editor={editor} onLink={() => setLinking(true)} />}
        {linking && !improve.busy && <LinkRow editor={editor} onClose={() => setLinking(false)} />}
        {attaches && <AttachTray items={files} choose={() => picker.current?.click()} />}
        {phone ? (
          <PhoneComposerRow words={words} tools={tools} counter={counter} send={sendButton} />
        ) : (
          <>
            {words}
            <div className="flex items-center gap-0.5 px-1 pb-1">
              {tools}
              {counter}
              {sendButton}
            </div>
          </>
        )}
      </div>
      <ImproveLine improve={improve} />
      {problem && <p className="mt-1 text-sm text-destructive-ink" role="alert">{problem}</p>}
    </div>
  );
}
