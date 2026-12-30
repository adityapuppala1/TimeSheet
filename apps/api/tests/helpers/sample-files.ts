/** Small files of every kind, made in memory. */
import { crc32, deflateRawSync } from "node:zlib";

export interface ZipPart {
  name: string;
  data: Buffer | string;
  packed?: boolean;
  /** Written into the header before the entry only: a program that goes by the directory does not see it. */
  headerSize?: number;
  headerMethod?: number;
  /** Another name in the header before the entry. */
  localName?: string;
  /** The fields behind the name, in the directory and in the header before the entry. */
  extra?: Buffer;
  localExtra?: Buffer;
  /** The size it says it has when it is opened, in both places. */
  says?: number;
}
/** The field that gives an entry another name. */
export function otherName(name: string): Buffer {
  const label = Buffer.from(name);
  const field = Buffer.alloc(9);
  field.writeUInt16LE(0x7075, 0);
  field.writeUInt16LE(5 + label.length, 2);
  field.writeUInt8(1, 4);
  return Buffer.concat([field, label]);
}
/** `between`: bytes before the directory that no entry names. */
export function zipOf(parts: ZipPart[], { between = Buffer.alloc(0), behind = Buffer.alloc(0) } = {}): Buffer {
  const [locals, centrals]: [Buffer[], Buffer[]] = [[], []];
  let offset = 0;
  for (const { name, data, packed = true, headerSize, headerMethod, localName, extra = Buffer.alloc(0), localExtra = Buffer.alloc(0), says } of parts) {
    const raw = Buffer.from(data as string);
    const body = packed ? deflateRawSync(raw) : raw;
    const label = Buffer.from(name);
    const localLabel = Buffer.from(localName ?? name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(headerMethod ?? (packed ? 8 : 0), 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(headerSize ?? body.length, 18);
    local.writeUInt32LE(headerSize ?? says ?? raw.length, 22);
    local.writeUInt16LE(localLabel.length, 26);
    local.writeUInt16LE(localExtra.length, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(packed ? 8 : 0, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(says ?? raw.length, 24);
    central.writeUInt16LE(label.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offset, 42);
    locals.push(local, localLabel, localExtra, body);
    centrals.push(central, label, extra);
    offset += 30 + localLabel.length + localExtra.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset + between.length, 16);
  return Buffer.concat([...locals, between, directory, end, behind]);
}

export const docx = (more: ZipPart[] = []): Buffer => zipOf([{ name: "[Content_Types].xml", data: "<Types/>" }, { name: "word/document.xml", data: "<w:document>Hello</w:document>" }, ...more]);
export const pdf = (more = ""): Buffer => Buffer.from(`%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n${more}\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
/** An MP4 as far as anybody looks: its first box, and then bytes that count up. */
export function mp4(bytes: number): Buffer {
  const film = Buffer.alloc(bytes);
  for (let i = 0; i + 4 <= bytes; i += 4) film.writeUInt32BE((i * 2_654_435_761) % 4_294_967_296, i);
  Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.from([0, 0, 2, 0]), Buffer.from("isommp41")]).copy(film);
  return film;
}
/** An old Office file: its mark, the name of its main stream, and what else is asked for. */
export const ole = (main: string, ...streams: string[]): Buffer => {
  const file = Buffer.alloc(4096);
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(file);
  [main, ...streams].forEach((name, i) => Buffer.from(name, "utf16le").copy(file, 1024 + i * 128));
  return file;
};
