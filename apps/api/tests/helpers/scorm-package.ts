/** Course packages made in memory, honest ones and others: for the tests of learning courses. */
import { crc32, deflateRawSync } from "node:zlib";

export interface Item {
  name: string;
  data?: Buffer;
  flags?: number;
  method?: number;
  /** What the lists claim, when it is a lie. */
  size?: number;
  crc?: number;
  attributes?: number;
}
export function zipOf(items: Item[]): Buffer {
  const [locals, centrals]: [Buffer[], Buffer[]] = [[], []];
  let at = 0;
  for (const { name, data = Buffer.from("x"), flags = 0, method = 8, size = data.length, crc = crc32(data), attributes = 0 } of items) {
    const [file, packed] = [Buffer.from(name), method === 8 ? deflateRawSync(data) : data];
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0); head.writeUInt16LE(flags, 2); head.writeUInt16LE(method, 4); head.writeUInt32LE(crc, 10); head.writeUInt32LE(packed.length, 14); head.writeUInt32LE(size, 18); head.writeUInt16LE(file.length, 22);
    const local = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), head, file, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(attributes >>> 0, 6); tail.writeUInt32LE(at, 10);
    centrals.push(Buffer.concat([Buffer.from("PK\x01\x02", "latin1"), Buffer.from([20, 3]), head.subarray(0, 24), Buffer.alloc(2), tail, file]));
    locals.push(local);
    at += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1"); end.writeUInt16LE(items.length, 8); end.writeUInt16LE(items.length, 10); end.writeUInt32LE(central.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, central, end]);
}
export const manifestOf = (over = "") => `<?xml version="1.0"?><manifest identifier="m" xmlns:adlcp="http://www.adlnet.org/xsd/adlcp_rootv1p2"><metadata><schema>ADL SCORM</schema><schemaversion>1.2</schemaversion></metadata><organizations><organization identifier="o"><title>Fire &amp; safety</title><item identifier="i" identifierref="r1"><title>Part</title></item></organization></organizations><resources><resource identifier="r1" type="webcontent" adlcp:scormtype="sco" href="index.html?x=1"><file href="index.html"/></resource>${over}</resources></manifest>`;
