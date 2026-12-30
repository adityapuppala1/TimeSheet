/**
 * Finds a text or some secret bytes again, whatever form they were written in: as they are, UTF-8, UTF-16 (both orders), hex, percent-encoded, a list of numbers, and base64 in each
 * of its three alignments and both alphabets, each of these also as UTF-16. scanner.spec.ts proves that every form is found in the middle of noise.
 */
export interface Needle {
  /** What it is a form of. */
  id: string;
  form: string;
  bytes: Buffer;
}
export interface Hit {
  id: string;
  form: string;
  at: number;
}

/** What base64 makes of some bytes that stand in the middle of others: only the letters that don't depend on the others. */
function insideBase64(bytes: Buffer, before: number): string {
  const all = Buffer.concat([Buffer.alloc(before), bytes]).toString("base64");
  return all.slice(Math.ceil((before * 8) / 6), Math.floor(((before + bytes.length) * 8) / 6));
}
/** Short pieces would be found by chance. */
const SHORTEST = 10;

function formsOf(bytes: Buffer, name: string): [string, string][] {
  const hex = bytes.toString("hex");
  const forms: [string, string][] = [
    [`${name} hex`, hex],
    [`${name} HEX`, hex.toUpperCase()],
    [`${name} percent`, hex.toUpperCase().replace(/../g, "%$&")],
    [`${name} \\x`, hex.replace(/../g, String.raw`\x$&`)],
    [`${name} numbers`, [...bytes].join(",")],
    [`${name} spaced numbers`, [...bytes].join(", ")]
  ];
  for (const before of [0, 1, 2]) {
    const text = insideBase64(bytes, before);
    const url = text.replaceAll("+", "-").replaceAll("/", "_");
    forms.push([`${name} base64+${before}`, text]);
    if (url !== text) forms.push([`${name} base64url+${before}`, url]);
    // In JSON some writers escape the slash.
    if (text.includes("/")) forms.push([`${name} base64+${before} in JSON`, text.replaceAll("/", String.raw`\/`)]);
  }
  return forms;
}
function needlesOf(id: string, plain: [string, Buffer][]): Needle[] {
  const all: Needle[] = [];
  for (const [name, bytes] of plain) {
    all.push({ id, form: name, bytes });
    for (const [form, text] of formsOf(bytes, name)) all.push({ id, form, bytes: Buffer.from(text, "latin1") }, { id, form: `${form} in UTF-16`, bytes: Buffer.from(text, "utf16le") });
  }
  return all.filter((one) => one.bytes.length >= SHORTEST);
}
/** `mark`: letters and digits only, small ones, so that JSON, HTML, an address and lower case leave them as they are. */
export const textNeedles = (id: string, mark: string): Needle[] =>
  needlesOf(id, [["UTF-8", Buffer.from(mark, "utf8")], ["UTF-16", Buffer.from(mark, "utf16le")], ["UTF-16BE", Buffer.from(mark, "utf16le").swap16()]]);
export const byteNeedles = (id: string, secret: Buffer): Needle[] => needlesOf(id, [["bytes", secret]]);

/** Looks for thousands of them at once: first the four bytes a needle starts with, in one table, and only then the rest of it. */
export class Finder {
  private readonly table = new Uint8Array(1 << 24);
  private readonly starts = new Map<number, Needle[]>();
  constructor(needles: readonly Needle[]) {
    for (const needle of needles) {
      const start = needle.bytes.readUInt32BE(0);
      this.table[Finder.place(start)] = 1;
      this.starts.set(start, [...(this.starts.get(start) ?? []), needle]);
    }
  }
  private static readonly place = (start: number) => (Math.imul(start, 0x9e3779b1) >>> 8) & 0xffffff;

  /** Each form of each text once, at its first place. */
  find(all: Buffer): Hit[] {
    const hits = new Map<string, Hit>();
    const { table, starts } = this;
    let four = 0;
    for (let at = 0; at < all.length; at++) {
      four = ((four << 8) | all[at]) >>> 0;
      if (at < 3 || table[(Math.imul(four, 0x9e3779b1) >>> 8) & 0xffffff] === 0) continue;
      for (const { id, form, bytes } of starts.get(four) ?? []) {
        const from = at - 3;
        if (!hits.has(`${id} ${form}`) && all.length >= from + bytes.length && all.compare(bytes, 0, bytes.length, from, from + bytes.length) === 0) hits.set(`${id} ${form}`, { id, form, at: from });
      }
    }
    return [...hits.values()];
  }
}
