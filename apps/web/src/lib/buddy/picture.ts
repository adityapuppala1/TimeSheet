/**
 * WHAT: a picture with more points than the server draws is made smaller here before it is uploaded (BUDDY_FILE_LIMITS). The size is read
 * from the file's first bytes, without opening the picture. Proportions and orientation stay. A moving picture is never flattened.
 */
import { BUDDY_FILE_LIMITS } from "@timesheet/shared";

export interface PictureInfo {
  family: "JPEG" | "PNG" | "WEBP" | "GIF";
  width: number;
  height: number;
  frames: number;
}

/** The server's: how many frames a moving picture may have. */
const FRAMES_MOST = 200;
/** Above this a browser is not asked to open it. */
const READ_MOST = 150 * 1024 * 1024;
/** Some phone browsers draw nothing on a larger canvas. Tried when the full limit does not work. */
const CANVAS_SAFE = 16_000_000;
const QUALITY = 0.9;

const be16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];
const le16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const be32 = (b: Uint8Array, at: number) => be16(b, at) * 0x10000 + be16(b, at + 2);
const le24 = (b: Uint8Array, at: number) => le16(b, at) + b[at + 2] * 0x10000;
const le32 = (b: Uint8Array, at: number) => le16(b, at) + le16(b, at + 2) * 0x10000;
const letters = (b: Uint8Array, at: number, n = 4) => String.fromCharCode(...b.subarray(at, at + n));

function jpeg(b: Uint8Array): PictureInfo | null {
  let at = 2;
  while (at + 9 < b.length && b[at] === 0xff) {
    const marker = b[at + 1];
    if (marker === 0xff) at += 1;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) at += 2;
    // "Start of frame", all kinds. C4, C8 and CC are something else.
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { family: "JPEG", width: be16(b, at + 7), height: be16(b, at + 5), frames: 1 };
    else at += 2 + be16(b, at + 2);
  }
  return null;
}

function gif(b: Uint8Array): PictureInfo {
  const table = (flags: number) => (flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0);
  let at = 13 + table(b[10]);
  let frames = 0;
  const skipBlocks = () => {
    while (at < b.length && b[at] !== 0) at += b[at] + 1;
    at += 1;
  };
  while (at < b.length) {
    if (b[at] === 0x21) at += 2;
    else if (b[at] === 0x2c) {
      frames += 1;
      at += 11 + table(b[at + 9]);
    } else break;
    skipBlocks();
  }
  return { family: "GIF", width: le16(b, 6), height: le16(b, 8), frames: Math.max(1, frames) };
}

function webp(b: Uint8Array): PictureInfo | null {
  let size: [number, number] | null = null;
  let frames = 0;
  for (let at = 12; at + 8 <= b.length; ) {
    const kind = letters(b, at);
    const length = le32(b, at + 4);
    const data = at + 8;
    if (kind === "VP8X") size = [le24(b, data + 4) + 1, le24(b, data + 7) + 1];
    else if (kind === "ANMF") frames += 1;
    else if (kind === "VP8 ") size ??= [le16(b, data + 6) & 0x3fff, le16(b, data + 8) & 0x3fff];
    else if (kind === "VP8L") {
      const bits = le32(b, data + 1);
      size ??= [(bits % 0x4000) + 1, (Math.floor(bits / 0x4000) % 0x4000) + 1];
    }
    at = data + length + (length % 2);
  }
  return size ? { family: "WEBP", width: size[0], height: size[1], frames: Math.max(1, frames) } : null;
}

/** null: not a picture that can be read here; the server decides. */
export function pictureInfo(b: Uint8Array): PictureInfo | null {
  if (b.length < 16) return null;
  if (b[0] === 0xff && b[1] === 0xd8) return jpeg(b);
  if (b[0] === 0x89 && letters(b, 1, 3) === "PNG" && b.length >= 24) return { family: "PNG", width: be32(b, 16), height: be32(b, 20), frames: 1 };
  if (letters(b, 0) === "GIF8") return gif(b);
  if (letters(b, 0) === "RIFF" && letters(b, 8) === "WEBP") return webp(b);
  return null;
}

/** FileReader, not Blob.arrayBuffer(): older Safari and the test DOM have none. */
const bytesOf = (file: Blob) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
    reader.readAsArrayBuffer(file);
  });

const ENDINGS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
/** The end of the name has to say what is inside. */
function renamed(name: string, type: string): string {
  const dot = name.lastIndexOf(".");
  const ending = name.slice(dot + 1).toLowerCase();
  if (ending === ENDINGS[type] || (type === "image/jpeg" && ending === "jpeg")) return name;
  return `${name.slice(0, dot)}.${ENDINGS[type]}`;
}
/** What to try, the best first. */
const TARGETS: Record<PictureInfo["family"], string[]> = { JPEG: ["image/jpeg"], PNG: ["image/png", "image/jpeg"], WEBP: ["image/webp", "image/jpeg"], GIF: ["image/png", "image/jpeg"] };

async function drawSmaller(file: File, family: PictureInfo["family"], most: number, mostBytes: number): Promise<File | null> {
  // Turned as the camera held it.
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  try {
    const scale = Math.sqrt(most / (bitmap.width * bitmap.height));
    canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
    canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    const types = TARGETS[family];
    for (const type of types) {
      context.clearRect(0, 0, canvas.width, canvas.height);
      // JPEG has no see-through parts: without this they turn black.
      if (type === "image/jpeg") {
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));
      // A browser that can't write a kind answers with another one. The last kind is taken also when it is large: the size is said then.
      if (blob?.type === type && (blob.size <= mostBytes || type === types.at(-1))) return new File([blob], renamed(file.name, type), { type, lastModified: file.lastModified });
    }
    return null;
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function fit(file: File, mostBytes: number): Promise<File | null> {
  if (file.size > READ_MOST) return file;
  const info = pictureInfo(await bytesOf(file));
  if (!info) return file;
  const { family, frames } = info;
  const pixels = info.width * info.height;
  const webpMost = BUDDY_FILE_LIMITS.webpPixelsMax;
  if (frames > 1) {
    const over = frames > FRAMES_MOST || pixels * frames > BUDDY_FILE_LIMITS.picturePixelsMax || (family === "WEBP" && pixels * 2 > webpMost);
    return over ? null : file;
  }
  const most = family === "WEBP" ? webpMost : BUDDY_FILE_LIMITS.picturePixelsMax;
  if (pixels <= most) return file;
  for (const cap of new Set([most, Math.min(most, CANVAS_SAFE)])) {
    const smaller = await drawSmaller(file, family, cap, mostBytes).catch(() => null);
    if (smaller) return smaller;
  }
  return null;
}

/** One picture at a time: an open one takes hundreds of megabytes. */
let line: Promise<unknown> = Promise.resolve();
/** The file to upload: `file` itself when it is small enough, a smaller one when it was not, null when this browser can't make it fit. */
export function fitPicture(file: File, mostBytes: number): Promise<File | null> {
  const turn = line.then(() => fit(file, mostBytes));
  line = turn.catch(() => undefined);
  return turn;
}
