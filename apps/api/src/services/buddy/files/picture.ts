/**
 * Pictures are drawn anew: what is sent on is made here, from the pixels alone. So where a picture was taken, with which camera, and whatever else
 * was hidden in the file stay behind, and the original is not kept.
 *
 * A picture has to be opened as a whole for this, so this is the one place where a file is in memory, in readable form: up to pictureMbMax, one
 * at a time on a server (check.ts). It is asked how large it is before it is opened: a small file can hold an enormous picture.
 */
import { BUDDY_FILE_LIMITS, BUDDY_GROUP_PICTURE } from "@timesheet/shared";
import sharp from "sharp";
import { FileRefused } from "./refusal.js";
import { inTurns } from "../shared-read.js";
import type { Family } from "./content.js";

/** Measured with noise, the worst case: a WebP of this size takes about 530 MB, and every other kind less than 300 MB. */
const PIXELS = BUDDY_FILE_LIMITS.picturePixelsMax;
const WEBP_PIXELS = BUDDY_FILE_LIMITS.webpPixelsMax;
const FRAMES_MOST = 200;
const PREVIEW_PX = 480;
const LONGEST_SECONDS = 60;

/** One picture at a time on this server, whichever workspace it is of and whatever it is for (chats, and hr-media). Called with the workspace, so they take turns. */
export const drawing = inTurns(1, 1);

export interface DrawnPicture {
  full: Buffer;
  preview: Buffer;
  type: string;
  width: number;
  height: number;
}

const TYPES = { JPEG: "image/jpeg", PNG: "image/png", WEBP: "image/webp", GIF: "image/gif" } as const;
export type Drawable = keyof typeof TYPES;
export const isDrawable = (family: Family): family is Drawable => family in TYPES;

async function sizeOf(original: Buffer, family: Drawable): Promise<{ frames: number }> {
  const { width = 0, height = 0, pages = 1, pageHeight } = await sharp(original, { limitInputPixels: false }).metadata();
  const pixels = width * (pageHeight ?? height);
  // Frames are written one after the other: more than two of them are not much more in memory than two.
  if (family === "WEBP" && pixels * Math.min(pages, 2) > WEBP_PIXELS) throw new FileRefused("PICTURE");
  if (pixels === 0 || pages > FRAMES_MOST || pixels * pages > PIXELS) throw new FileRefused("PICTURE");
  return { frames: pages };
}

/** What the library says quotes the file. That it does not open is all anybody needs. */
async function opened<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof FileRefused) throw error;
    throw new FileRefused("PICTURE");
  }
}

/** For the picture of a group: the middle of it as a square, upright, and of a moving picture the first frame. */
export const drawSquare = (original: Buffer, family: Drawable): Promise<DrawnPicture> =>
  opened(async () => {
    await sizeOf(original, family);
    const upright = await sharp(original, { limitInputPixels: PIXELS, failOn: "error" })
      .rotate()
      .resize({ width: BUDDY_GROUP_PICTURE.px, height: BUDDY_GROUP_PICTURE.px, fit: "cover", position: "centre" })
      .timeout({ seconds: LONGEST_SECONDS })
      .webp({ quality: 88 })
      .toBuffer();
    const preview = await sharp(upright).resize(BUDDY_GROUP_PICTURE.previewPx).webp({ quality: 80 }).toBuffer();
    return { full: upright, preview, type: TYPES.WEBP, width: BUDDY_GROUP_PICTURE.px, height: BUDDY_GROUP_PICTURE.px };
  });

export const drawAnew = (original: Buffer, family: Drawable): Promise<DrawnPicture> =>
  opened(async () => {
    const { frames } = await sizeOf(original, family);
    const moving = frames > 1;
    const source = sharp(original, { animated: moving, limitInputPixels: PIXELS, failOn: "error" }).timeout({ seconds: LONGEST_SECONDS });
    const upright = moving ? source : source.rotate();
    const encoded = { JPEG: () => upright.jpeg({ quality: 90 }), PNG: () => upright.png(), WEBP: () => upright.webp({ quality: 90 }), GIF: () => upright.gif() }[family]();
    const { data: full, info } = await encoded.toBuffer({ resolveWithObject: true });
    const preview = await sharp(full, { limitInputPixels: PIXELS }).resize({ width: PREVIEW_PX, height: PREVIEW_PX, fit: "inside", withoutEnlargement: true }).webp({ quality: 75 }).timeout({ seconds: LONGEST_SECONDS }).toBuffer();
    return { full, preview, type: TYPES[family], width: info.width, height: info.pageHeight ?? info.height };
  });
