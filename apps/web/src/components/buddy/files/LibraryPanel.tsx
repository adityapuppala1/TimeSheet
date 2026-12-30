/**
 * WHAT: what was shared in one chat: pictures and video, other files, links, and pinned messages, newest first, in pages. Only from
 * messages you can see. Nothing of it is kept after the panel closes.
 */
import { useInfiniteQuery } from "@tanstack/react-query";
import { MessageSquare, X } from "lucide-react";
import { useEffect, useState } from "react";
import { BUDDY_FILE_LIMITS, type BuddyLibraryKind, type BuddyLibraryPage } from "@timesheet/shared";
import { goToMessage, pin } from "../../../lib/buddy/engine";
import { sayError } from "../../../lib/buddy/errors";
import { fileWords } from "../../../lib/buddy/files";
import { dayLabel, nameOf, type People } from "../../../lib/buddy/format";
import { useOffline } from "../../../lib/buddy/outage";
import { useBuddy } from "../../../lib/buddy/store";
import { runInBackground } from "../../../lib/run-in-background";
import { buddyChatApi } from "../../../services/buddy-chat-api";
import { Button } from "../../ui/button";
import { toast } from "../../ui/toaster";
import { MessageText } from "../MessageRow";
import { Dots, IconButton } from "../parts";
import { FileViewer, type ViewerItem } from "./FileViewer";
import { AudioPlayer } from "./MediaPlayers";
import { DocTile, MediaTile } from "./MessageFiles";
import { useChatSource, type FileSource } from "./source";

const TABS: { kind: BuddyLibraryKind; label: string; empty: string }[] = [
  { kind: "MEDIA", label: "Media", empty: "No pictures or videos yet." },
  { kind: "DOCUMENTS", label: "Files", empty: "No files yet." },
  { kind: "LINKS", label: "Links", empty: "No links yet." },
  { kind: "PINNED", label: "Pinned", empty: "Nothing is pinned." }
];
/** A page of links can be empty and still have more: go on by itself this often. */
const EMPTY_PAGES = 5;

/** A link is shown as an address to press only when it is one of the web or of mail. */
const safeLink = (url: string) => (/^(https?:\/\/|mailto:)/i.test(url) ? url : undefined);

type Go = (at: { seq: number; threadSeq: number | null }) => void;
const ShowInChat = ({ onClick }: Readonly<{ onClick: () => void }>) => <IconButton icon={MessageSquare} label="Show in chat" onClick={onClick} />;

interface Listing {
  pages: BuddyLibraryPage[];
  source: FileSource;
  who: (id: string | null) => string;
  go: Go;
}

/** A file that can't be shown as a picture here: its name, and the way to its message. */
const NameSquare = ({ name, onClick }: Readonly<{ name: string; onClick: () => void }>) => (
  <button type="button" onClick={onClick} className="focus-ring grid aspect-square w-full place-items-center rounded-[10px] bg-muted p-1 text-center text-xs text-muted-foreground" aria-label={`Show ${name} in chat`}>
    <span className="line-clamp-3 wrap-anywhere">{name}</span>
  </button>
);

function Media({ pages, source, who, go }: Readonly<Listing>) {
  const [viewing, setViewing] = useState<number | null>(null);
  const files = pages.flatMap((p) => p.files);
  const shown = files.filter((f) => !f.file.withdrawn && f.file.shown !== null);
  const items: ViewerItem[] = shown.map((f) => ({ file: f.file, by: who(f.senderId), at: f.sentAt }));
  return (
    <>
      <ul className="grid grid-cols-3 gap-1">
        {files.map((entry) => (
          <li key={entry.file.id} className="min-w-0">
            {entry.file.withdrawn || entry.file.shown === null ? (
              <NameSquare name={entry.file.withdrawn ? "No longer available" : entry.file.name} onClick={() => go(entry)} />
            ) : (
              <MediaTile file={entry.file} source={source} className="aspect-square" label={`${entry.file.kind === "VIDEO" ? "Play video" : "Open picture"}: ${entry.file.name}, ${who(entry.senderId)}, ${dayLabel(entry.sentAt)}`} onOpen={() => setViewing(shown.indexOf(entry))} />
            )}
          </li>
        ))}
      </ul>
      {viewing !== null && <FileViewer items={items} start={viewing} source={source} onClose={() => setViewing(null)} />}
    </>
  );
}

const Documents = ({ pages, source, who, go }: Readonly<Listing>) => (
  <ul className="grid min-w-0 gap-2">
    {pages.flatMap((p) => p.files).map((entry) => (
      <li key={entry.file.id} className="flex min-w-0 items-center gap-1 border-b border-border pb-2 last:border-0">
        <div className="min-w-0 flex-1 [&_[data-file]]:min-w-0">
          {entry.file.shown === "AUDIO" && !entry.file.withdrawn ? <AudioPlayer file={entry.file} source={source} /> : <DocTile file={entry.file} source={source} note={who(entry.senderId)} />}
        </div>
        <ShowInChat onClick={() => go(entry)} />
      </li>
    ))}
  </ul>
);

const Links = ({ pages, who, go }: Readonly<Listing>) => (
  <ul className="grid min-w-0 gap-1">
    {pages.flatMap((p) => p.links).map((link) => (
      <li key={`${link.seq}:${link.url}`} className="flex min-w-0 items-center gap-1 border-b border-border py-1 last:border-0">
        <div className="min-w-0 flex-1">
          <a href={safeLink(link.url)} target="_blank" rel="noopener noreferrer" className="focus-ring block wrap-anywhere rounded-sm text-sm font-semibold text-(--buddy-ink) underline">{link.url}</a>
          <p className="text-xs text-muted-foreground">Shared by {who(link.senderId)}, {dayLabel(link.sentAt)}</p>
        </div>
        <ShowInChat onClick={() => go(link)} />
      </li>
    ))}
  </ul>
);

function Pinned({ pages, who, go, chatId, reload }: Readonly<Listing & { chatId: number; reload: () => unknown }>) {
  const mayPin = useBuddy((s) => Boolean(s.status?.available && s.views[chatId] && !s.views[chatId].sendBlock));
  const unpin = (seq: number) => runInBackground(pin(chatId, seq, false).then(reload, (error: unknown) => toast.error(sayError(error))));
  return (
    <ul className="grid min-w-0 gap-2">
      {pages.flatMap((p) => p.messages).map((message) => (
        <li key={message.seq} className="min-w-0 rounded-lg border border-border p-2">
          <div className="flex min-w-0 items-center gap-1">
            <p className="min-w-0 flex-1 truncate text-sm">
              <span className="font-bold">{who(message.senderId)}</span> <span className="text-xs text-muted-foreground">{dayLabel(message.sentAt)}</span>
            </p>
            <ShowInChat onClick={() => go(message)} />
          </div>
          <div className="min-w-0 wrap-anywhere text-sm">
            {message.html ? <MessageText html={message.html} /> : <p>{fileWords(message.files) || "This message can't be opened."}</p>}
          </div>
          {mayPin && <Button variant="ghost" className="mt-1" onClick={() => unpin(message.seq)}>Unpin</Button>}
        </li>
      ))}
    </ul>
  );
}

export function LibraryPanel({ chatId, onClose, onShow }: Readonly<{ chatId: number; onClose: () => void; onShow?: (at: { chatId: number; seq: number; threadSeq: number | null }) => void }>) {
  const [kind, setKind] = useState<BuddyLibraryKind>("MEDIA");
  const source = useChatSource(chatId);
  const offline = useOffline();
  const meId = useBuddy((s) => s.meId);
  const answer = useInfiniteQuery({
    queryKey: ["buddy", "library", chatId, kind],
    queryFn: ({ pageParam }) => buddyChatApi.library(chatId, kind, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.cursor ?? undefined,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false
  });
  const pages = answer.data?.pages ?? [];
  const count = pages.reduce((sum, p) => sum + p.files.length + p.links.length + p.messages.length, 0);
  const people: People = Object.fromEntries(pages.flatMap((p) => p.people).map((p) => [p.id, p]));
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isError } = answer;
  useEffect(() => {
    if (!isError && hasNextPage && !isFetchingNextPage && count === 0 && pages.length > 0 && pages.length < EMPTY_PAGES) runInBackground(fetchNextPage());
  }, [count, pages.length, hasNextPage, isFetchingNextPage, fetchNextPage, isError]);
  const tab = TABS.find((t) => t.kind === kind)!;
  const listing: Listing = {
    pages,
    source,
    who: (id) => nameOf(people, id, meId),
    go: ({ seq, threadSeq }) => {
      const at = { chatId, seq, threadSeq };
      goToMessage(at);
      onShow?.(at);
    }
  };
  const list = {
    MEDIA: <Media {...listing} />,
    DOCUMENTS: <Documents {...listing} />,
    LINKS: <Links {...listing} />,
    PINNED: <Pinned {...listing} chatId={chatId} reload={answer.refetch} />
  }[kind];
  return (
    <aside aria-label="Library" className="flex h-full min-h-0 min-w-0 flex-col bg-card">
      <header className="flex min-h-[60px] items-center justify-between gap-2 border-b border-border px-3">
        <h2 className="font-bold" tabIndex={-1} data-panel-title>Library</h2>
        <IconButton icon={X} label="Close the library" onClick={onClose} />
      </header>
      <div role="group" aria-label="Kind" className="flex border-b border-border p-1">
        {TABS.map((t) => (
          <button key={t.kind} type="button" aria-pressed={t.kind === kind} onClick={() => setKind(t.kind)} className="focus-ring min-h-[44px] min-w-0 flex-1 truncate rounded-md px-1 text-sm font-semibold text-muted-foreground aria-pressed:bg-primary/10 aria-pressed:text-foreground">
            {t.label}
          </button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-y-auto overflow-x-hidden p-3">
        {offline && <p className="rounded-md bg-warning/15 px-3 py-2 text-sm font-medium" role="status">You're offline. The library needs a connection.</p>}
        {answer.isPending && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Dots /> Loading…</p>}
        {isError && (
          <div role="alert" className="grid justify-items-start gap-2 text-sm">
            <p>{sayError(answer.error, "The library could not be loaded.")}</p>
            <Button variant="outline" onClick={() => runInBackground(count ? fetchNextPage() : answer.refetch())}>Try again</Button>
          </div>
        )}
        {count > 0 && <div key={kind} className="min-w-0">{list}</div>}
        {!answer.isPending && !isError && count === 0 && !hasNextPage && <p className="text-sm text-muted-foreground" role="status">{tab.empty}</p>}
        {hasNextPage && !isError && (count > 0 || pages.length >= EMPTY_PAGES) && (
          <Button variant="outline" className="min-h-[44px]" disabled={isFetchingNextPage} onClick={() => runInBackground(fetchNextPage())}>{isFetchingNextPage ? "Loading…" : "Show more"}</Button>
        )}
        {kind === "PINNED" && count > 0 && <p className="text-xs text-muted-foreground">Pinned for everyone in this chat. {BUDDY_FILE_LIMITS.pinsMax} at most.</p>}
        <p className="text-xs text-muted-foreground">Only people in this chat can open these.</p>
      </div>
    </aside>
  );
}
