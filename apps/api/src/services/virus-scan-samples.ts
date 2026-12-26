/**
 * WHAT: the harmless samples testVirusScanner sends to clamd, and what their answers mean for an admin.
 *
 * WHY: a clamd that answers PING can still check nothing (no signatures) or say "OK" for files it cannot look
 * inside. The samples are made in memory and never written to disk, where this server's own antivirus could
 * remove them; for the same reason the EICAR text is never whole in this file.
 */
import { crc32 } from "node:zlib";

/** The EICAR test file (eicar.org): every scanner reports it, and it does nothing. */
export const eicar = (): Buffer => Buffer.from(["X5O!P%@AP[4\\PZX54(P^)7CC)7}", "$EICAR-STANDARD-", "ANTIVIRUS-TEST-FILE!", "$H+H*"].join(""), "latin1");

/** A ZIP of one stored file. `locked` marks it as password-protected (the content is never opened). */
export function tinyZip(name: string, data: Buffer, { locked = false } = {}): Buffer {
  const label = Buffer.from(name, "latin1");
  const flags = locked ? 1 : 0;
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(flags, 6);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(label.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(flags, 8);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(label.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + label.length, 12);
  end.writeUInt32LE(local.length + label.length + data.length, 16);
  return Buffer.concat([local, label, data, central, label, end]);
}

/** ZIPs inside ZIPs, deeper than clamd follows (MaxRecursion, 17 by default). */
export function deepZip(levels = 40): Buffer {
  let zip: Buffer = Buffer.from("harmless");
  for (let level = 0; level < levels; level++) zip = tinyZip(`${level}.zip`, zip);
  return zip;
}

const STALE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** "ClamAV 1.5.5/28210/Sun Dec 13 06:26:32 2026" -> how old the signatures are. */
function signatureAge(version: string): number | null {
  const made = Date.parse(`${version.split("/")[2] ?? ""} UTC`);
  return Number.isNaN(made) ? null : Math.floor((Date.now() - made) / DAY_MS);
}

/**
 * `scan` answers "ok", "error" or the name of what was found. `problem`: do not rely on this scanner.
 * `notes`: it works, but its administrator should change something.
 */
export async function checkScannerWithSamples(
  scan: (sample: Buffer) => Promise<string>,
  version: string,
  maxBytes: number
): Promise<{ problem?: string; notes: string[] }> {
  const notes: string[] = [];
  const [plain, zipped] = [await scan(eicar()), await scan(tinyZip("sample.txt", eicar()))];
  if (!plain.includes("Eicar") && !plain.includes("EICAR")) {
    return { problem: "The scanner answers, but it did not recognise the harmless test file. Its virus signatures may be missing.", notes };
  }
  if (zipped === "ok" || zipped === "error") {
    return { problem: "The scanner does not look inside ZIP files. Turn on ScanArchive in clamd.conf.", notes };
  }
  if ((await scan(Buffer.alloc(maxBytes))) !== "ok") {
    notes.push(`It refuses files of ${Math.round(maxBytes / 1024 / 1024)} MB, so large uploads will fail. Raise StreamMaxLength in clamd.conf.`);
  }
  if (!(await scan(tinyZip("sample.txt", Buffer.from("harmless"), { locked: true }))).startsWith("Heuristics.Encrypted")) {
    notes.push("It does not report files with a password. TimeSphere refuses locked ZIP, Office and PDF files itself; to catch locked RAR and 7z files inside a ZIP too, set AlertEncrypted yes in clamd.conf.");
  }
  if (!(await scan(deepZip())).startsWith("Heuristics.Limits.Exceeded")) {
    notes.push("It does not report archives that are too large to check in full. Set AlertExceedsMax yes in clamd.conf.");
  }
  const age = signatureAge(version);
  if (age !== null && age > STALE_DAYS) notes.push(`Its virus signatures are ${age} days old. Check that freshclam runs.`);
  return { notes };
}
