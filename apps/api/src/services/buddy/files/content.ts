/**
 * What a file really is, by its first bytes, whatever its name and the browser say. Only kinds that are known are let through, so a program, a
 * script, HTML, SVG or a disk image is refused because it is none of them, not because it is on a list.
 */
import { buddyFileEnding } from "@timesheet/shared";
import type { ByteSource } from "./blob.js";
import { FileRefused } from "./refusal.js";

/** MOVIE: MP4 and what is built like it. TEXT is only a guess here; assertText reads all of it. */
export type Family = "JPEG" | "PNG" | "WEBP" | "GIF" | "HEIC" | "MOVIE" | "QUICKTIME" | "WEBM" | "MP3" | "AAC" | "WAV" | "OGG" | "FLAC" | "PDF" | "ZIP" | "OLE" | "TEXT";

const BY_ENDING: Readonly<Record<string, readonly Family[]>> = {
  jpg: ["JPEG"],
  jpeg: ["JPEG"],
  png: ["PNG"],
  webp: ["WEBP"],
  gif: ["GIF"],
  heic: ["HEIC"],
  heif: ["HEIC"],
  mp4: ["MOVIE"],
  m4v: ["MOVIE"],
  // Some programs write "mov" with the mark of MP4.
  mov: ["QUICKTIME", "MOVIE"],
  webm: ["WEBM"],
  weba: ["WEBM"],
  mp3: ["MP3"],
  m4a: ["MOVIE"],
  aac: ["AAC"],
  wav: ["WAV"],
  ogg: ["OGG"],
  oga: ["OGG"],
  opus: ["OGG"],
  flac: ["FLAC"],
  pdf: ["PDF"],
  doc: ["OLE"],
  xls: ["OLE"],
  ppt: ["OLE"],
  txt: ["TEXT"],
  log: ["TEXT"],
  md: ["TEXT"],
  csv: ["TEXT"],
  tsv: ["TEXT"],
  ...Object.fromEntries(["docx", "dotx", "docm", "xlsx", "xltx", "xlsm", "xlsb", "pptx", "potx", "ppsx", "pptm", "odt", "ods", "odp", "zip"].map((ending) => [ending, ["ZIP"] as const]))
};

const bytes = (hex: string): Buffer => Buffer.from(hex.replaceAll(" ", ""), "hex");
const STARTS: readonly (readonly [Buffer, Family])[] = [
  [bytes("ff d8 ff"), "JPEG"],
  [bytes("89 50 4e 47 0d 0a 1a 0a"), "PNG"],
  [Buffer.from("GIF87a"), "GIF"],
  [Buffer.from("GIF89a"), "GIF"],
  [Buffer.from("OggS"), "OGG"],
  [Buffer.from("fLaC"), "FLAC"],
  [Buffer.from("ID3"), "MP3"],
  [Buffer.from("%PDF-"), "PDF"],
  [bytes("50 4b 03 04"), "ZIP"],
  [bytes("d0 cf 11 e0 a1 b1 1a e1"), "OLE"]
];
const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1", "heif"]);
/** The first box of a QuickTime film without a mark of its kind. */
const OLD_FILM = new Set(["moov", "mdat", "wide", "free", "skip", "pnot"]);

const text = (head: Buffer, at: number, length = 4): string => head.toString("latin1", at, at + length);
export const startsWith = (head: Buffer, magic: Buffer): boolean => head.subarray(0, magic.length).equals(magic);

function filmFamily(head: Buffer): Family | null {
  if (text(head, 4) !== "ftyp") return OLD_FILM.has(text(head, 4)) ? "QUICKTIME" : null;
  const brand = text(head, 8);
  if (HEIC_BRANDS.has(brand)) return "HEIC";
  return brand === "qt  " ? "QUICKTIME" : "MOVIE";
}
/** Two bytes are little to go by, so only the values a real frame can have. Layer I is left out: nobody uses it, and it begins like a text in UTF-16. */
function soundFamily(head: Buffer): Family | null {
  if (head[0] !== 0xff) return null;
  if ((head[1] & 0xf6) === 0xf0) return "AAC";
  const layerAndRate = (head[1] & 0xe0) === 0xe0 && (head[1] & 0x18) !== 0x08 && (head[1] & 0x06) !== 0 && (head[1] & 0x06) !== 0x06 && head[2] >> 4 !== 0x0f && (head[2] & 0x0c) !== 0x0c;
  return layerAndRate ? "MP3" : null;
}
function familyOf(head: Buffer): Family {
  const known = STARTS.find(([magic]) => startsWith(head, magic));
  if (known) return known[1];
  if (text(head, 0) === "RIFF" && text(head, 8) === "WEBP") return "WEBP";
  if (text(head, 0) === "RIFF" && text(head, 8) === "WAVE") return "WAV";
  // Matroska in general can hold anything; "webm" is written into the first bytes of the kind a browser plays.
  if (startsWith(head, bytes("1a 45 df a3"))) return head.subarray(0, 128).includes("webm") ? "WEBM" : "TEXT";
  return filmFamily(head) ?? soundFamily(head) ?? "TEXT";
}

/** Pictures, films, sound and PDFs by their name and their first bytes: a program that opens them shows them, whatever stands at their end. */
export function isShownAsNamed(head: Buffer, ending: string): boolean {
  const family = familyOf(head);
  return Object.hasOwn(BY_ENDING, ending) && !["ZIP", "OLE", "TEXT"].includes(family) && BY_ENDING[ending].includes(family);
}
/** What it is by its first bytes, whatever its name. */
export const familyAt = async (source: ByteSource): Promise<Family> => familyOf(await source.at(0, 512));

/** NOT_AS_NAMED when the content is something else than the name says. */
export async function assertAsNamed(source: ByteSource, name: string): Promise<Family> {
  const family = await familyAt(source);
  const wanted = BY_ENDING[buddyFileEnding(name)] ?? [];
  if (!wanted.includes(family)) throw new FileRefused(family === "OLE" && wanted.includes("ZIP") && (await isLockedOffice(source)) ? "LOCKED" : "NOT_AS_NAMED");
  if (family === "TEXT") await assertText(source);
  return family;
}

/** A new Office file with a password is an old one around the encrypted bytes. The person should learn that it is the password. */
const LOCKED_STREAM = Buffer.from("EncryptedPackage", "utf16le");
async function isLockedOffice(source: ByteSource): Promise<boolean> {
  let before = Buffer.alloc(0);
  for await (const piece of source.all()) {
    if (Buffer.concat([before, piece]).includes(LOCKED_STREAM)) return true;
    before = Buffer.from(piece.subarray(Math.max(0, piece.length - LOCKED_STREAM.length)));
  }
  return false;
}

/* ---------- Text ---------- */

/** What no text has: control characters other than tab, line breaks, form feed and escape. */
const isControl = (byte: number): boolean => byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0c && byte !== 0x1b;
/** Browsers and shells would run these, whatever the name says. */
const SCRIPT = /^\s*(?:#!|<\?(?:php|xml)|<!doctype|<(?:html|head|body|script|svg|iframe|object|embed)\b|mz\b)/i;

const WIDE: Partial<Record<string, "utf-16le" | "utf-16be">> = { fffe: "utf-16le", feff: "utf-16be" };

async function assertText(source: ByteSource): Promise<void> {
  const head = await source.at(0, 4096);
  const wide = WIDE[head.toString("hex", 0, 2)] ?? null;
  if (SCRIPT.test(new TextDecoder(wide ?? "utf-8").decode(head))) throw new FileRefused("NOT_AS_NAMED");
  if (wide) return assertWideText(source, wide);
  for await (const piece of source.all()) if (piece.some(isControl)) throw new FileRefused("NOT_AS_NAMED");
}
async function assertWideText(source: ByteSource, encoding: string): Promise<void> {
  const decoder = new TextDecoder(encoding, { fatal: true });
  try {
    for await (const piece of source.all()) {
      const part = decoder.decode(piece, { stream: true });
      for (let i = 0; i < part.length; i += 1) if (isControl(part.charCodeAt(i))) throw new FileRefused("NOT_AS_NAMED");
    }
    decoder.decode();
  } catch (error) {
    if (error instanceof FileRefused || !(error instanceof TypeError)) throw error;
    throw new FileRefused("NOT_AS_NAMED");
  }
}
