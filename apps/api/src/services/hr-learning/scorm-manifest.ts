/**
 * imsmanifest.xml of a SCORM 1.2 package: its title and the page it starts with. Not an XML parser: no entities, nothing to load, one pass
 * from start to end, so a hostile file costs no more time than its length.
 */
import { AppError } from "../../middleware/error.js";
import { badScormName, findScormEntry, type ScormEntry } from "./scorm-zip.js";

const MANIFEST_MAX_BYTES = 2 * 1024 * 1024;
const TAGS_MAX = 100_000;
const refused = (why: string) => new AppError(422, `This package can't be used: ${why}`, { code: "HR_LEARNING_PACKAGE_INVALID" });

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (raw: string) => raw.replaceAll(/&(amp|lt|gt|quot|apos);/g, (_all, name: string) => ENTITIES[name]!).trim();

interface Tag {
  /** Lower case, without a prefix. */
  name: string;
  closes: boolean;
  /** What stands between the name and the ">". */
  inside: string;
  /** The text up to the next tag. */
  text: string;
}
const localName = (name: string) => name.slice(name.lastIndexOf(":") + 1).toLowerCase();
/** Where the tag that begins at `from` ends: the ">" outside quotation marks. */
function tagEnd(xml: string, from: number): number {
  let quote = "";
  for (let i = from; i < xml.length; i += 1) {
    const c = xml[i]!;
    if (quote !== "") quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
  }
  return -1;
}
/** What ends a part that is no tag: a comment, plain text, or an instruction. null: a tag. */
function endMarkAt(xml: string, at: number): string | null {
  if (xml.startsWith("<!--", at)) return "-->";
  if (xml.startsWith("<![CDATA[", at)) return "]]>";
  if (xml.startsWith("<?", at)) return "?>";
  if (xml[at + 1] === "!") throw refused("its manifest is not a plain SCORM manifest.");
  return null;
}
function tagIn(xml: string, open: number, end: number): Tag {
  const closes = xml[open + 1] === "/";
  const words = xml.slice(open + (closes ? 2 : 1), end);
  const name = /^[^\s/]{0,100}/.exec(words)![0];
  return { name: localName(name), closes, inside: words.slice(name.length), text: "" };
}
function tagsOf(xml: string): Tag[] {
  const tags: Tag[] = [];
  const say = (text: string) => {
    const last = tags.at(-1);
    if (last) last.text += text;
  };
  let at = 0;
  while (at < xml.length) {
    const open = xml.indexOf("<", at);
    if (open === -1) break;
    say(plain(xml.slice(at, open)));
    const skip = endMarkAt(xml, open);
    const end = skip === null ? tagEnd(xml, open + 1) : xml.indexOf(skip, open + 2);
    if (end === -1) throw refused("its manifest is damaged.");
    if (skip === "]]>") say(xml.slice(open + 9, end).trim());
    if (skip === null) {
      if (tags.length >= TAGS_MAX) throw refused("its manifest is too large.");
      tags.push(tagIn(xml, open, end));
    }
    at = end + (skip?.length ?? 1);
  }
  return tags;
}
/** The names in lower case. A prefix goes, but for "xml:". */
function attributesOf({ inside }: Tag): Map<string, string> {
  const found = new Map<string, string>();
  let at = 0;
  for (;;) {
    const is = inside.indexOf("=", at);
    if (is === -1) return found;
    const name = inside.slice(at, is).trim().toLowerCase();
    let from = is + 1;
    while (/\s/.test(inside[from] ?? "")) from += 1;
    const end = inside[from] === '"' || inside[from] === "'" ? inside.indexOf(inside[from]!, from + 1) : -1;
    if (end === -1) return found;
    found.set(name.startsWith("xml:") ? name : localName(name), plain(inside.slice(from + 1, end)));
    at = end + 1;
  }
}

export interface ScormStart {
  title: string;
  /** A path in the package, with what follows a "?" as the package wrote it. */
  launch: string;
}
export function readScormManifest(bytes: Buffer, entries: readonly ScormEntry[]): ScormStart {
  if (bytes.length > MANIFEST_MAX_BYTES) throw refused("its manifest is too large.");
  const isUtf16 = bytes[0] === 0xff && bytes[1] === 0xfe;
  const xml = bytes.toString(isUtf16 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
  const tags = tagsOf(xml);
  const opening = (name: string) => tags.filter((t) => !t.closes && t.name === name);
  const version = opening("schemaversion")[0]?.text;
  if (version !== undefined && version !== "1.2") throw refused("it is not SCORM 1.2. Export the course again and choose SCORM 1.2.");
  if (version === undefined && !xml.toLowerCase().includes("adlcp_rootv1p2")) throw refused("its manifest does not say that it is SCORM 1.2.");
  const base = opening("resources").map(attributesOf)[0]?.get("xml:base") ?? "";
  const units = opening("resource").map(attributesOf).filter((r) => r.get("scormtype")?.toLowerCase() === "sco" && r.get("href"));
  if (units.length === 0) throw refused("it has no page to start with.");
  const wanted = new Set(opening("item").flatMap((i) => attributesOf(i).get("identifierref") ?? []));
  const used = units.filter((u) => wanted.size === 0 || wanted.has(u.get("identifier") ?? ""));
  if (used.length !== 1) throw refused("it has several parts that report on their own. Export it as one part, or as one package for each.");
  const start = `${base}${used[0]!.get("xml:base") ?? ""}${used[0]!.get("href")!}`;
  const cut = /[?#]/.exec(start)?.index ?? start.length;
  const [path, query] = [start.slice(0, cut), start.slice(cut)];
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    // Written without encoding: the name as it stands.
  }
  const entry = badScormName(decoded) ? null : findScormEntry(entries, decoded);
  if (!entry || !/\.x?html?$/i.test(entry[0]) || entry[0].length + query.length > 500) throw refused("the page it starts with is missing.");
  const organization = tags.findIndex((t) => !t.closes && t.name === "organization");
  const title = organization === -1 ? undefined : tags.slice(organization).find((t) => !t.closes && t.name === "title" && t.text !== "")?.text;
  return { title: (title ?? "Course package").replaceAll(/\s+/g, " ").slice(0, 150), launch: entry[0] + query };
}
