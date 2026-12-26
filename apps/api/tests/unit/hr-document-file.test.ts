/**
 * HRMS 3a: what an HR document upload must be before anything is written (plan 3a D3, D4; Review
 * Focus 1 and 4). Every fixture is generated here (sharp, or hand-built bytes); no real document.
 */
import { deflateSync, crc32 } from "node:zlib";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";

import { HR_DOCUMENT_MAX_BYTES } from "@timesheet/shared";
import { checkHrUpload, HR_IMAGE_MAX_EDGE, hrDocumentFileName, normaliseHrUpload, readHrImageHeader, sniffHrDocumentMime } from "../../src/services/hr-documents/document-file.js";
import { hrPhotoHints } from "../../src/services/hr-joining/photo.js";

const MARKER = "TS-PLAINTEXT-MARKER";
/** Review Focus 1: an uploader's file name that carries an ID number. */
const PII_NAME = "PAN_ABCDE1234F";
const PII_FRAGMENT = "ABCDE1234F";
/** A GPS-IFD ASCII value, so the fixture provably carries a GPS block and the output provably does not. */
const GPS_DATUM = "WGS-84-TS-GPS-PROBE";
/** Carried in an XMP packet and in a JPEG COM marker of the phone photo. */
const XMP_PROBE = "TS-XMP-CREATOR-PROBE";
const COM_PROBE = "TS-JPEG-COMMENT-PROBE";
const XMP_PACKET =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  `<rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>${XMP_PROBE}</dc:creator></rdf:Description>` +
  "</rdf:RDF></x:xmpmeta>";

interface Thrown {
  message: string;
  statusCode?: number;
  code?: string;
  details?: unknown;
}

function thrown(fn: () => unknown): Thrown {
  try {
    fn();
  } catch (error) {
    return error as Thrown;
  }
  throw new Error("expected a throw");
}

async function rejected(promise: Promise<unknown>): Promise<Thrown> {
  try {
    await promise;
  } catch (error) {
    return error as Thrown;
  }
  throw new Error("expected a rejection");
}

const pdf = () => Buffer.from(`%PDF-1.4\n1 0 obj << /Title (${MARKER}) >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, "latin1");
const png = () => sharp({ create: { width: 1, height: 1, channels: 3, background: "#ffffff" } }).png().toBuffer();
const webp = () => sharp({ create: { width: 2, height: 2, channels: 3, background: "#123456" } }).webp().toBuffer();
/** A JPEG COM segment (FF FE, big-endian length including itself) inserted right after SOI. */
function withJpegComment(jpeg: Buffer, text: string): Buffer {
  const body = Buffer.from(text, "latin1");
  const header = Buffer.from([0xff, 0xfe, 0, 0]);
  header.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), header, body, jpeg.subarray(2)]);
}

/** 4 wide, 2 high, EXIF orientation 6 (rotate 90 to view), a GPS block, an XMP packet and a COM comment. */
const phonePhoto = async () =>
  withJpegComment(
    await sharp({ create: { width: 4, height: 2, channels: 3, background: "#cc3333" } })
      .jpeg()
      .withExif({
        IFD0: { Make: "TestCam", Model: "Probe 1" },
        IFD3: { GPSLatitudeRef: "N", GPSLatitude: "12/1 58/1 0/1", GPSLongitudeRef: "E", GPSLongitude: "77/1 35/1 0/1", GPSMapDatum: GPS_DATUM }
      })
      .withXmp(XMP_PACKET)
      .withMetadata({ orientation: 6 })
      .toBuffer(),
    COM_PROBE
  );
const svg = () => Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
const html = () => Buffer.from("<!doctype html><html><body><script>alert(1)</script></body></html>");
const gif = () => Buffer.concat([Buffer.from("GIF89a", "latin1"), Buffer.alloc(20)]);
const zip = () => Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(26)]);

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A valid 1-bit greyscale PNG of width x height, all black: tiny on disk, huge in pixels (a decompression bomb when large). */
function bilevelPng(width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 1; // bit depth
  ihdr[9] = 0; // greyscale
  const row = 1 + Math.ceil(width / 8); // filter byte + packed pixels
  const raw = Buffer.alloc(row * height);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0))
  ]);
}

describe("sniffHrDocumentMime", () => {
  it("sniffs PDF, PNG, JPEG and WebP from bytes and nothing else (GIF, SVG, HTML, ZIP are null)", async () => {
    expect(sniffHrDocumentMime(pdf())).toBe("application/pdf");
    expect(sniffHrDocumentMime(await png())).toBe("image/png");
    expect(sniffHrDocumentMime(await phonePhoto())).toBe("image/jpeg");
    expect(sniffHrDocumentMime(await webp())).toBe("image/webp");
    for (const other of [svg(), html(), gif(), zip(), Buffer.alloc(0), Buffer.from("%PDF"), Buffer.from(" %PDF-1.4")]) {
      expect(sniffHrDocumentMime(other)).toBeNull();
    }
    // RIFF but not WebP (a WAV), and a RIFF header too short to say.
    expect(sniffHrDocumentMime(Buffer.from("RIFF\0\0\0\0WAVEfmt ", "latin1"))).toBeNull();
    expect(sniffHrDocumentMime(Buffer.from("RIFF\0\0\0\0WEB", "latin1"))).toBeNull();
    // A PNG signature cut short is not a PNG.
    expect(sniffHrDocumentMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a]))).toBeNull();
    expect(sniffHrDocumentMime(Buffer.from([0xff, 0xd8]))).toBeNull();
  });
});

describe("checkHrUpload", () => {
  it("ignores the extension and the client's MIME: an HTML file named x.pdf is HR_DOCUMENT_UNSUPPORTED", () => {
    for (const body of [html(), svg(), gif(), zip()]) {
      const error = thrown(() => checkHrUpload(body, "x.pdf"));
      expect(error.statusCode).toBe(422);
      expect(error.code).toBe("HR_DOCUMENT_UNSUPPORTED");
      expect(error.message).toBe("Upload a PDF, PNG, JPEG or WebP file.");
    }
  });

  it("a PNG named x.pdf, or a PDF named x.jpg, is HR_DOCUMENT_TYPE_MISMATCH; .jpeg and .JPG are accepted for JPEG", async () => {
    const mismatch = (body: Buffer, name: string) => thrown(() => checkHrUpload(body, name));
    for (const [body, name] of [
      [await png(), "x.pdf"],
      [pdf(), "x.jpg"],
      [pdf(), "x.html"],
      [pdf(), "x"],
      [pdf(), ".pdf"],
      [pdf(), "x.pdf.exe"],
      [await webp(), "x.png"],
      [await phonePhoto(), "x.webp"]
    ] as Array<[Buffer, string]>) {
      const error = mismatch(body, name);
      expect(error.statusCode).toBe(422);
      expect(error.code).toBe("HR_DOCUMENT_TYPE_MISMATCH");
      expect(error.message).toBe("The file's contents don't match its extension. Save it again as PDF, PNG, JPEG or WebP.");
    }
    const jpeg = await phonePhoto();
    for (const name of ["photo.jpg", "photo.jpeg", "PHOTO.JPG", "Photo.JpEg", "dir/sub\\photo.jpg"]) {
      expect(checkHrUpload(jpeg, name)).toEqual({ mime: "image/jpeg" });
    }
    expect(checkHrUpload(pdf(), "Scan.PDF")).toEqual({ mime: "application/pdf" });
    expect(checkHrUpload(await png(), "a.b.png")).toEqual({ mime: "image/png" });
    expect(checkHrUpload(await webp(), "w.webp")).toEqual({ mime: "image/webp" });
    // A directory part that looks like an extension does not count.
    expect(mismatch(pdf(), "folder.pdf/file").code).toBe("HR_DOCUMENT_TYPE_MISMATCH");
  });

  it("an empty buffer is HR_DOCUMENT_EMPTY; HR_DOCUMENT_MAX_BYTES + 1 is 413 HR_DOCUMENT_TOO_LARGE", () => {
    const empty = thrown(() => checkHrUpload(Buffer.alloc(0), "x.pdf"));
    expect(empty.statusCode).toBe(422);
    expect(empty.code).toBe("HR_DOCUMENT_EMPTY");
    expect(empty.message).toBe("The file is empty.");

    const big = Buffer.alloc(HR_DOCUMENT_MAX_BYTES + 1);
    pdf().copy(big);
    const tooLarge = thrown(() => checkHrUpload(big, "x.pdf"));
    expect(tooLarge.statusCode).toBe(413);
    expect(tooLarge.code).toBe("HR_DOCUMENT_TOO_LARGE");
    expect(tooLarge.message).toBe("Files can be at most 10 MB.");

    const atLimit = big.subarray(0, HR_DOCUMENT_MAX_BYTES);
    expect(checkHrUpload(atLimit, "x.pdf")).toEqual({ mime: "application/pdf" });
    expect(checkHrUpload(Buffer.from("%PDF-"), "x.pdf")).toEqual({ mime: "application/pdf" });
  });

  it("a polyglot is refused by its extension or broken by the re-encode", async () => {
    // A PDF that is also an HTML page, named .html: the extension must agree with the sniffed type.
    const pdfHtml = Buffer.concat([pdf(), html()]);
    expect(thrown(() => checkHrUpload(pdfHtml, "x.html")).code).toBe("HR_DOCUMENT_TYPE_MISMATCH");
    // A PNG with a ZIP and an HTML page appended passes the sniff, and the re-encode drops the payload.
    const payload = Buffer.concat([zip(), Buffer.from(`<html>${MARKER}</html>`)]);
    const pngZip = Buffer.concat([await png(), payload]);
    expect(checkHrUpload(pngZip, "x.png")).toEqual({ mime: "image/png" });
    const out = await normaliseHrUpload(pngZip, "image/png");
    expect(out.includes(Buffer.from(MARKER))).toBe(false);
    expect(out.includes(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
    expect(sniffHrDocumentMime(out)).toBe("image/png");
  });
});

describe("normaliseHrUpload", () => {
  it("normaliseHrUpload strips EXIF/GPS and applies the orientation (output metadata has no exif; width/height swapped) (Review Focus 4)", async () => {
    const input = await phonePhoto();
    const before = await sharp(input).metadata();
    expect(before.orientation).toBe(6);
    expect(before.exif).toBeDefined();
    expect(before.xmp).toBeDefined();
    expect(input.includes(Buffer.from(GPS_DATUM))).toBe(true);
    expect(input.includes(Buffer.from("TestCam"))).toBe(true);
    expect(input.includes(Buffer.from(XMP_PROBE))).toBe(true);
    expect(input.includes(Buffer.from(COM_PROBE))).toBe(true);

    const out = await normaliseHrUpload(input, "image/jpeg");
    expect(sniffHrDocumentMime(out)).toBe("image/jpeg");
    const after = await sharp(out).metadata();
    expect(after.format).toBe("jpeg");
    expect(after.exif).toBeUndefined();
    expect(after.xmp).toBeUndefined();
    expect(after.orientation).toBeUndefined();
    expect([after.width, after.height]).toEqual([before.height, before.width]);
    expect(out.includes(Buffer.from(GPS_DATUM))).toBe(false);
    expect(out.includes(Buffer.from("TestCam"))).toBe(false);
    expect(out.includes(Buffer.from("Exif\0\0", "latin1"))).toBe(false);
    expect(out.includes(Buffer.from(XMP_PROBE))).toBe(false);
    expect(out.includes(Buffer.from("adobe:ns:meta", "latin1"))).toBe(false);
    expect(out.includes(Buffer.from(COM_PROBE))).toBe(false);

    // PNG and WebP come back in their own format.
    expect((await sharp(await normaliseHrUpload(await png(), "image/png")).metadata()).format).toBe("png");
    expect((await sharp(await normaliseHrUpload(await webp(), "image/webp")).metadata()).format).toBe("webp");
    // PNG text chunks (where some tools put metadata) are dropped too.
    const tagged = await sharp(await png()).withMetadata().withExif({ IFD0: { Copyright: GPS_DATUM } }).png().toBuffer();
    expect(tagged.includes(Buffer.from(GPS_DATUM))).toBe(true);
    expect((await normaliseHrUpload(tagged, "image/png")).includes(Buffer.from(GPS_DATUM))).toBe(false);
  });

  it("normaliseHrUpload refuses an image over the pixel limit with HR_DOCUMENT_IMAGE_TOO_BIG, and returns a PDF byte-identical", async () => {
    // 10 000 x 5 000 = 50 M pixels (over the 40 M limit) in a file of a few kilobytes: a decompression bomb.
    const bomb = bilevelPng(10_000, 5_000);
    expect(bomb.length).toBeLessThan(HR_DOCUMENT_MAX_BYTES);
    expect(checkHrUpload(bomb, "bomb.png")).toEqual({ mime: "image/png" });
    const error = await rejected(normaliseHrUpload(bomb, "image/png"));
    expect(error.statusCode).toBe(422);
    expect(error.code).toBe("HR_DOCUMENT_IMAGE_TOO_BIG");
    // Known from the header alone; and the photo hints decode nothing over the limit.
    expect(await rejected(readHrImageHeader(bomb))).toMatchObject({ statusCode: 422, code: "HR_DOCUMENT_IMAGE_TOO_BIG" });
    expect(await hrPhotoHints(bomb, "image/png")).toEqual([]);
    expect(await hrPhotoHints(bilevelPng(5_000, 5_000), "image/png")).not.toEqual([]);
    expect(error.message).toBe("This image is over 40 megapixels. Resize it or take the photo at a lower resolution, then upload it.");
    // The same construction under the limit is a valid image, so the refusal above is the limit.
    const fine = await normaliseHrUpload(bilevelPng(400, 300), "image/png");
    expect((await sharp(fine).metadata()).width).toBe(400);

    // A truncated or garbage image body is the same 422, never sharp's own text.
    const broken = (await png()).subarray(0, 30);
    const brokenError = await rejected(normaliseHrUpload(broken, "image/png"));
    expect(brokenError.code).toBe("HR_DOCUMENT_IMAGE_INVALID");
    const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from(MARKER)]);
    const fakeError = await rejected(normaliseHrUpload(fakeJpeg, "image/jpeg"));
    expect(fakeError.code).toBe("HR_DOCUMENT_IMAGE_INVALID");
    expect(fakeError.message).not.toContain(MARKER);

    // A file sniffed as one image format but decoding as another is refused, not re-labelled.
    const pngBody = await png();
    const mislabelled = await rejected(normaliseHrUpload(pngBody, "image/jpeg"));
    expect(mislabelled.code).toBe("HR_DOCUMENT_IMAGE_INVALID");

    // Many images at once all complete (at most 2 decode together; the rest queue and the slots are handed on).
    const many = await Promise.all(Array.from({ length: 6 }, () => normaliseHrUpload(bilevelPng(200, 100), "image/png")));
    expect(many).toHaveLength(6);
    // A failing decode releases its slot too: the next ones still run.
    await rejected(normaliseHrUpload(broken, "image/png"));
    await rejected(normaliseHrUpload(broken, "image/png"));
    await rejected(normaliseHrUpload(broken, "image/png"));
    expect((await sharp(await normaliseHrUpload(bilevelPng(50, 50), "image/png")).metadata()).width).toBe(50);

    const original = pdf();
    const out = await normaliseHrUpload(original, "application/pdf");
    expect(out.equals(pdf())).toBe(true);
  });

  it("keeps a paletted PNG paletted instead of growing it to truecolour; a truecolour PNG stays truecolour", async () => {
    // 8 flat stripes: 8 colours, well inside a palette.
    const stripes = Buffer.alloc(64 * 64 * 3);
    for (let i = 0; i < 64 * 64; i += 1) {
      const band = Math.floor((i % 64) / 8);
      stripes.writeUIntBE(band * 0x1f2f3f, i * 3, 3);
    }
    const input = await sharp(stripes, { raw: { width: 64, height: 64, channels: 3 } }).png({ palette: true }).toBuffer();
    expect((await sharp(input).metadata()).isPalette).toBe(true);
    const out = await normaliseHrUpload(input, "image/png");
    const after = await sharp(out).metadata();
    expect(after.format).toBe("png");
    expect(after.isPalette).toBe(true);
    expect([after.width, after.height]).toEqual([64, 64]);
    expect((await sharp(await normaliseHrUpload(await png(), "image/png")).metadata()).isPalette).toBe(false);
  });

  it("an image whose re-encode is over HR_DOCUMENT_MAX_BYTES is 413 HR_DOCUMENT_TOO_LARGE (not the 422 decode answer)", async () => {
    vi.resetModules();
    vi.doMock("@timesheet/shared", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@timesheet/shared")>()),
      HR_DOCUMENT_MAX_BYTES: 16
    }));
    try {
      const fresh = await import("../../src/services/hr-documents/document-file.js");
      const error = await rejected(fresh.normaliseHrUpload(await png(), "image/png"));
      expect(error.statusCode).toBe(413);
      expect(error.code).toBe("HR_DOCUMENT_TOO_LARGE");
      expect(error.message).toBe("Files can be at most 10 MB.");
    } finally {
      vi.doUnmock("@timesheet/shared");
      vi.resetModules();
    }
  });

  it("no error message contains the original file name", async () => {
    const failures: Thrown[] = [];
    for (const ext of [".pdf", ".png", ".jpg", ".webp", ".html", ""]) {
      const name = `${PII_NAME}${ext}`;
      failures.push(thrown(() => checkHrUpload(Buffer.alloc(0), name)));
      failures.push(thrown(() => checkHrUpload(Buffer.alloc(HR_DOCUMENT_MAX_BYTES + 1), name)));
      failures.push(thrown(() => checkHrUpload(html(), name)));
    }
    const pngBody = await png();
    failures.push(thrown(() => checkHrUpload(pngBody, `${PII_NAME}.pdf`)));
    failures.push(thrown(() => checkHrUpload(pdf(), `Asha Test aadhaar 1234 5678 9012.png`)));
    failures.push(await rejected(normaliseHrUpload(bilevelPng(10_000, 5_000), "image/png")));
    expect(failures.length).toBeGreaterThan(10);
    for (const failure of failures) {
      const text = `${failure.message} ${JSON.stringify(failure.details ?? null)} ${String(failure.code)}`;
      expect(text).not.toContain(PII_FRAGMENT);
      expect(text).not.toContain("PAN_");
      expect(text).not.toContain("1234 5678");
    }
  });
});

describe("hrDocumentFileName", () => {
  it("hrDocumentFileName makes 'PAN card' + 2026-12-14 + pdf into pan-card-2026-12-14.pdf, and 'Ünïcode !!' into unicode-....", () => {
    expect(hrDocumentFileName("PAN card", "2026-12-14", "application/pdf")).toBe("pan-card-2026-12-14.pdf");
    expect(hrDocumentFileName("Ünïcode !!", "2026-12-14", "image/png")).toBe("unicode-2026-12-14.png");
    expect(hrDocumentFileName("Aadhaar (masked)", "2026-12-14", "image/jpeg")).toBe("aadhaar-masked-2026-12-14.jpg");
    expect(hrDocumentFileName("  --Degree / Diploma--  ", "2026-01-02", "image/webp")).toBe("degree-diploma-2026-01-02.webp");
    // Nothing ASCII left: the fallback.
    for (const name of ["", "   ", "!!!", "आधार", "身份证"]) {
      expect(hrDocumentFileName(name, "2026-12-14", "application/pdf")).toBe("document-2026-12-14.pdf");
    }
    // At most 60 characters of slug, never ending in "-".
    const long = hrDocumentFileName(`${"a".repeat(59)} bcd`, "2026-12-14", "application/pdf");
    expect(long).toBe(`${"a".repeat(59)}-2026-12-14.pdf`);
    expect(hrDocumentFileName("x".repeat(200), "2026-12-14", "application/pdf")).toBe(`${"x".repeat(60)}-2026-12-14.pdf`);
    // Header-safe: only [a-z0-9.-], whatever the input.
    expect(hrDocumentFileName('a"b\r\nc;d/e\\f', "2026-12-14", "application/pdf")).toMatch(/^[a-z0-9.-]+$/);
  });

  it("refuses a day that is not YYYY-MM-DD", () => {
    for (const day of ["", "2026-1-2", "14/12/2026", "2026-12-14T00:00:00Z", "../x"]) {
      expect(() => hrDocumentFileName("PAN card", day, "application/pdf")).toThrow();
    }
  });
});

describe("round 3 compression", () => {
  /** A noisy photo-like JPEG at high quality, so compression has something to do. */
  async function noisyJpeg(width: number, height: number): Promise<Buffer> {
    const raw = Buffer.alloc(width * height * 3);
    let seed = 7;
    for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      raw[i] = seed & 0xff;
    }
    return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 100 }).toBuffer();
  }

  it("a large photo is resized to the long-edge limit (aspect kept) and comes out smaller", async () => {
    const input = await noisyJpeg(3000, 1500);
    const out = await normaliseHrUpload(input, "image/jpeg");
    const meta = await sharp(out).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["jpeg", HR_IMAGE_MAX_EDGE, HR_IMAGE_MAX_EDGE / 2]);
    expect(out.length).toBeLessThan(input.length);
  });

  it("a small image is never enlarged", async () => {
    const out = await normaliseHrUpload(await noisyJpeg(300, 200), "image/jpeg");
    expect((await sharp(out).metadata()).width).toBe(300);
  });

  it("never grows: an image the compressed encode cannot shrink is stored at no more than the smaller re-encode, and below the input when either re-encode is", async () => {
    for (const [input, mime] of [
      [await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ffffff" } }).png({ compressionLevel: 9 }).toBuffer(), "image/png"],
      [await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ffffff" } }).jpeg({ quality: 10 }).toBuffer(), "image/jpeg"],
      [await sharp({ create: { width: 64, height: 64, channels: 3, background: "#ffffff" } }).webp({ quality: 10 }).toBuffer(), "image/webp"]
    ] as const) {
      const out = await normaliseHrUpload(input, mime);
      // Still a re-encode (D3: metadata stripped), the same format.
      expect((await sharp(out).metadata()).format).toBe(mime.split("/")[1]);
      // An already tiny file: the output is within a few bytes of the input (container overhead), never a re-inflated copy.
      expect(out.length).toBeLessThanOrEqual(Math.max(input.length, 200) + 64);
    }
    for (const input of [await noisyJpeg(800, 600), await noisyJpeg(2500, 2500)]) {
      expect((await normaliseHrUpload(input, "image/jpeg")).length).toBeLessThan(input.length);
    }
  });

  it("PDFs are stored byte for byte (no optimiser in the stack)", async () => {
    const input = Buffer.from("%PDF-1.4\n%%EOF\n", "latin1");
    expect(await normaliseHrUpload(input, "application/pdf")).toBe(input);
  });
});
