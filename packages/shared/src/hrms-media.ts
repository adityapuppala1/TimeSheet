/**
 * WHAT: pictures, videos, YouTube links, hashtags and mentions, the same for announcements (hrms-announcements.ts), the introduction of a
 * survey (hrms-surveys.ts) and a lesson (hrms-learning.ts). Plan: docs/superpowers/plans/2027-01-01-media-and-tags.md.
 *
 * A text holds a mention as `@[user id]`: the name is looked up when it is read, so it is never an old one. A hashtag is a word of the text.
 */
import { z } from "zod";
import { hrOptionalPlainText } from "./hrms-audience.js";
import { hrStrictObject } from "./hrms-documents.js";

const MB = 1024 * 1024;

/* ---------- Media ---------- */

export const HR_MEDIA_MAX = 6;
export const HR_MEDIA_ALT_MAX = 300;
export const hrMediaKinds = ["IMAGE", "VIDEO", "YOUTUBE"] as const;
export type HrMediaKind = (typeof hrMediaKinds)[number];
export type HrMediaFileKind = Exclude<HrMediaKind, "YOUTUBE">;
export const HR_MEDIA_KIND_LABELS: Record<HrMediaKind, string> = { IMAGE: "Picture", VIDEO: "Video", YOUTUBE: "YouTube video" };
export const HR_MEDIA_FILE_MAX_BYTES: Record<HrMediaFileKind, number> = { IMAGE: 10 * MB, VIDEO: 100 * MB };
/** For the file picker. What a file really is, the server decides by its content. */
export const HR_MEDIA_ACCEPT: Record<HrMediaFileKind, readonly string[]> = { IMAGE: ["image/jpeg", "image/png", "image/gif", "image/webp"], VIDEO: ["video/mp4", "video/webm"] };
export const HR_MEDIA_EMAIL_NOTE = "This announcement has pictures or a video. Open it in TimeSphere.";

export interface HrYoutubeVideo {
  youtubeId: string;
  /** 0: from the beginning. */
  startSeconds: number;
}
const YOUTUBE_ID = /^[\w-]{11}$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const START_MAX = 86_400;

/** "90", "90s" or "1h2m3s". Anything else: from the beginning. */
/** As long as an id, but they stand for a playlist and for whatever a channel sends now. */
const NO_VIDEO = new Set(["videoseries", "live_stream"]);
function startOf(text: string | null): number {
  const found = /^(?:(\d{1,2})h)?(?:(\d{1,4})m)?(?:(\d{1,5})s?)?$/.exec(text ?? "");
  if (!found) return 0;
  const [hours, minutes, seconds] = [found[1], found[2], found[3]].map((n) => Number(n ?? 0)) as [number, number, number];
  return Math.min(START_MAX, hours * 3600 + minutes * 60 + seconds);
}
function youtubeIdOf(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  const [first = "", second = ""] = url.pathname.split("/").slice(1);
  if (host === "youtu.be") return first;
  if (!YOUTUBE_HOSTS.has(host)) return null;
  if (first === "watch") return url.searchParams.get("v");
  return ["shorts", "embed", "live"].includes(first) ? second : null;
}
/** Pure. null: not the address of one YouTube video. */
export function parseHrYoutubeLink(link: string): HrYoutubeVideo | null {
  const text = link.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol) || url.username !== "" || url.password !== "" || url.port !== "") return null;
  const youtubeId = youtubeIdOf(url);
  if (youtubeId === null || !YOUTUBE_ID.test(youtubeId) || NO_VIDEO.has(youtubeId)) return null;
  return { youtubeId, startSeconds: startOf(url.searchParams.get("t") ?? url.searchParams.get("start")) };
}
export const hrYoutubeLink = ({ youtubeId, startSeconds }: HrYoutubeVideo): string => `https://youtu.be/${youtubeId}` + (startSeconds > 0 ? `?t=${startSeconds}` : "");
/** For the frame, and only after a tap: until then nothing is asked of YouTube. The frame needs referrerpolicy="strict-origin-when-cross-origin". */
export const hrYoutubeEmbedUrl = ({ youtubeId, startSeconds }: HrYoutubeVideo): string => `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&playsinline=1` + (startSeconds > 0 ? `&start=${startSeconds}` : "");

const described = {
  /** What it shows, for somebody who can't see it. */
  alt: hrOptionalPlainText(HR_MEDIA_ALT_MAX),
  /** It only decorates, so it needs no description. */
  decorative: z.boolean()
};
const fileId = z.string().min(1).max(191);
export const hrMediaInputSchema = z
  .discriminatedUnion("kind", [
    hrStrictObject({ kind: z.literal("IMAGE"), fileId, ...described }),
    hrStrictObject({ kind: z.literal("VIDEO"), fileId, ...described }),
    hrStrictObject({ kind: z.literal("YOUTUBE"), link: z.string("Paste a YouTube link.").max(500, "Paste a YouTube link.").refine((l) => parseHrYoutubeLink(l) !== null, "Paste the link of one YouTube video."), ...described })
  ])
  .refine((m) => m.decorative || m.alt !== "", { path: ["alt"], message: "Describe it in a few words, or mark it as decoration." });
export type HrMediaInput = z.infer<typeof hrMediaInputSchema>;
/** In the order they are shown. */
export const hrMediaListSchema = z
  .array(hrMediaInputSchema)
  .max(HR_MEDIA_MAX, `Add ${HR_MEDIA_MAX} pictures and videos or fewer.`)
  .refine((all) => {
    const files = all.flatMap((m) => (m.kind === "YOUTUBE" ? [] : [m.fileId]));
    return new Set(files).size === files.length;
  }, "Add each file once.");

/** The answer to an upload. It belongs to nothing until it is saved with one, and is removed after a day. */
export interface HrMediaUpload {
  fileId: string;
  kind: HrMediaFileKind;
  mime: string;
  sizeBytes: number;
  /** null for a video. */
  width: number | null;
  height: number | null;
  /** For this signed-in browser only: it works in <img> and <video>, and asks each time whether the person may see it. */
  url: string;
}
export interface HrMediaFileView extends HrMediaUpload {
  alt: string;
  decorative: boolean;
}
export interface HrMediaYoutubeView extends HrYoutubeVideo {
  kind: "YOUTUBE";
  /** As it is sent back in a save. */
  link: string;
  alt: string;
  decorative: boolean;
}
export type HrMediaView = HrMediaFileView | HrMediaYoutubeView;

/** What an editor sends back for what it got. */
export function hrMediaInputOf(m: HrMediaView): HrMediaInput {
  const words = { alt: m.alt, decorative: m.decorative };
  return m.kind === "YOUTUBE" ? { kind: "YOUTUBE", link: m.link, ...words } : { kind: m.kind, fileId: m.fileId, ...words };
}

/* ---------- Hashtags and mentions ---------- */

export const HR_TAG_MIN = 2;
export const HR_TAG_MAX = 40;
/** Of one text. The others stay words. */
export const HR_TAGS_MAX = 30;
export const HR_MENTIONS_MAX = 50;
/** Stands for somebody whose data was erased. */
export const HR_MENTION_FORMER = "former";
export const HR_FORMER_USER = "Former user";

export const hrMentionToken = (userId: string): string => `@[${userId}]`;

export type HrTextPiece = { kind: "TEXT"; text: string } | { kind: "TAG"; text: string; tag: string } | { kind: "PERSON"; text: string; userId: string };

/** As it is stored and compared. */
export const hrTagKey = (tag: string): string => tag.replace(/^#/, "").normalize("NFC").toLowerCase();
const isTag = (word: string): boolean => {
  const letters = [...hrTagKey(word)].length;
  return letters >= HR_TAG_MIN && letters <= HR_TAG_MAX;
};
// Group 1 is what stands before a hashtag. It is no lookbehind, because older iPhones can't read one.
const PIECE = /@\[([\w-]{1,191})\]|(^|[^\p{L}\p{M}\p{N}_&#/@])#([\p{L}\p{M}\p{N}_]+)/gu;

/** Pure: the text in pieces, in order. Joined again, `text` of all pieces is the text. */
export function hrTextPieces(text: string): HrTextPiece[] {
  const pieces: HrTextPiece[] = [];
  let from = 0;
  const upTo = (at: number) => {
    if (at > from) pieces.push({ kind: "TEXT", text: text.slice(from, at) });
  };
  for (const found of text.matchAll(PIECE)) {
    const [whole, userId, before = "", word = ""] = found;
    const at = found.index + before.length;
    if (userId === undefined && !isTag(word)) continue;
    upTo(at);
    from = found.index + whole.length;
    pieces.push(userId === undefined ? { kind: "TAG", text: `#${word}`, tag: hrTagKey(word) } : { kind: "PERSON", text: whole, userId });
  }
  upTo(text.length);
  return pieces;
}
export const hrTagsOf = (text: string): string[] => [...new Set(hrTextPieces(text).flatMap((p) => (p.kind === "TAG" ? [p.tag] : [])))].slice(0, HR_TAGS_MAX);
/** Without those whose data was erased. */
export const hrMentionsOf = (text: string): string[] => [...new Set(hrTextPieces(text).flatMap((p) => (p.kind === "PERSON" && p.userId !== HR_MENTION_FORMER ? [p.userId] : [])))];

/** With or without the "#". */
export const hrTagQuery = z.string().trim().max(HR_TAG_MAX + 1).optional();
export const hrTagQuerySchema = hrStrictObject({ tag: hrTagQuery });

/** Somebody a text names, with today's name. An id that is not in the list: show HR_FORMER_USER. */
export interface HrMentionedPerson {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** They left: `name` is HR_FORMER_USER. */
  left: boolean;
}
/** For HR. */
export interface HrMentionedPersonCheck extends HrMentionedPerson {
  /** false: they can't see it, so nobody tells them that they are mentioned. */
  inAudience: boolean;
}
export const hrMentionSearchSchema = hrStrictObject({ q: z.string().trim().max(100).optional() });
export interface HrMentionChoices {
  items: { id: string; name: string; jobTitle: string | null; avatarUrl: string | null }[];
}

/** What a reader gets beside the text. */
export interface HrRichText {
  media: HrMediaView[];
  tags: string[];
  people: HrMentionedPerson[];
}
/** What HR gets beside the text. */
export interface HrRichTextEdit extends HrRichText {
  people: HrMentionedPersonCheck[];
}
