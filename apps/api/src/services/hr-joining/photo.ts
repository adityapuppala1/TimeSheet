/**
 * Plain checks of a photo by code (programme phase 5 D21): its size, whether it is sharp, and its light. Hints only: the file is stored
 * either way. PDFs are not checked.
 */
import sharp from "sharp";
import type { HrPhotoHint } from "@timesheet/shared";
import { HR_IMAGE_MAX_PIXELS } from "../hr-documents/document-file.js";

/** The long side below which small print cannot be read. */
const SMALL_EDGE = 700;
const EDGE = 1000;
const DARK = 60;
const BRIGHT = 60;
/** The spread of a photo's edges: text that is in focus is far above it, a blurred page far below. */
const BLUR = 6;

const LIMIT = { limitInputPixels: HR_IMAGE_MAX_PIXELS };

/** Never throws, and decodes nothing over the pixel limit: a photo that cannot be measured gets no hint. */
export async function hrPhotoHints(bytes: Buffer, mime: string): Promise<HrPhotoHint[]> {
  if (!mime.startsWith("image/")) return [];
  try {
    const { width = 0, height = 0 } = await sharp(bytes, LIMIT).metadata();
    if (Math.max(width, height) < SMALL_EDGE) return ["TOO_SMALL"];
    const grey = await sharp(bytes, LIMIT).resize({ width: EDGE, height: EDGE, fit: "inside", withoutEnlargement: true }).flatten({ background: "white" }).greyscale().raw().toBuffer({ resolveWithObject: true });
    const { data, info } = grey;
    let sum = 0;
    let burnt = 0;
    for (const value of data) {
      sum += value;
      if (value > 253) burnt += 1;
    }
    const mean = sum / data.length;
    const hints: HrPhotoHint[] = [];
    if (mean < DARK) hints.push("TOO_DARK");
    // A scan is white all over; glare is white with little ink left.
    if ((burnt * 100) / data.length > BRIGHT && spread(data) < BLUR) hints.push("TOO_BRIGHT");
    if (hints.length === 0 && sharpness(data, info.width, info.height) < BLUR) hints.push("BLURRED");
    return hints;
  } catch {
    return [];
  }
}

function spread(data: Buffer): number {
  let sum = 0;
  let squares = 0;
  for (const value of data) {
    sum += value;
    squares += value * value;
  }
  const mean = sum / data.length;
  return Math.sqrt(Math.max(0, squares / data.length - mean * mean));
}

/** The spread of the Laplacian: how hard the edges in the picture are. */
function sharpness(data: Buffer, width: number, height: number): number {
  let sum = 0;
  let squares = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += 1) {
    for (let x = 1; x < width - 1; x += 1) {
      const at = y * width + x;
      const edge = 4 * data[at] - data[at - 1] - data[at + 1] - data[at - width] - data[at + width];
      sum += edge;
      squares += edge * edge;
      count += 1;
    }
  }
  if (count === 0) return Number.POSITIVE_INFINITY;
  const mean = sum / count;
  return Math.sqrt(Math.max(0, squares / count - mean * mean));
}
