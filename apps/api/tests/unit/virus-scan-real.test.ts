/**
 * The malware gate against REAL clamd daemons and REAL locked files. Skipped unless both are given:
 *   SCAN_SAMPLES_DIR  a folder of files named by what they are (…-locked…, zip-…, pdf-noedit-…, the rest plain)
 *   SCAN_PORTS        "name:port,name:port" of clamd daemons on this machine; "strict" has the recommended settings
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { eicar, tinyZip } from "../../src/services/virus-scan-samples.js";

const dir = process.env.SCAN_SAMPLES_DIR ?? "";
const daemons = (process.env.SCAN_PORTS ?? "").split(",").filter(Boolean).map((d) => ({ name: d.split(":")[0]!, port: Number(d.split(":")[1]) }));

vi.mock("../../src/config/prisma.js", () => ({
  prisma: { globalTicketSettings: { findUnique: async () => ({ virusScanEnabled: true }) } }
}));
const envMock = { CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: 0 };
vi.mock("../../src/config/env.js", () => ({ env: new Proxy({}, { get: (_t, k) => (envMock as never)[k] }) }));
const { assertUploadIsClean, testVirusScanner } = await import("../../src/services/virus-scan.service.js");

const LOCKED = /locked|zipcrypto|zip-aes|^inner|hidden/;
/** Only clamd's own AlertEncrypted sees a locked 7z. */
const NEEDS_ALERT = /7z/;

describe.runIf(dir && daemons.length)("a real clamd", () => {
  describe.each(daemons)("$name", ({ name, port }) => {
    it.each(dir ? fs.readdirSync(dir) : ["none"])("%s", async (file) => {
      envMock.CLAMAV_PORT = port;
      const answer = await assertUploadIsClean(fs.readFileSync(path.join(dir, file)), file).then(() => "accepted", (e: Error) => e.message);
      if (!LOCKED.test(file)) expect(answer).toBe("accepted");
      else if (name === "strict" || !NEEDS_ALERT.test(file)) expect(answer).toMatch(/protected with a password/);
    });

    it("finds the test file, alone and in a ZIP", async () => {
      envMock.CLAMAV_PORT = port;
      await expect(assertUploadIsClean(eicar(), "a.txt")).rejects.toThrow(/identified it as .*eicar/i);
      await expect(assertUploadIsClean(tinyZip("a.txt", eicar()), "a.zip")).rejects.toThrow(/identified it as .*eicar/i);
    });

    it("finds the test file in a ZIP whose entry headers hide the sizes", async () => {
      envMock.CLAMAV_PORT = port;
      const zip = tinyZip("a.txt", eicar());
      zip.writeUInt32LE(0xffffffff, 18);
      zip.writeUInt32LE(0xffffffff, 22);
      await expect(assertUploadIsClean(zip, "a.zip")).rejects.toThrow(/identified it as .*eicar/i);
    });

    it("passes its own test, and says what to change", async () => {
      envMock.CLAMAV_PORT = port;
      const result = await testVirusScanner();
      console.info(name, JSON.stringify(result, null, 1));
      expect(result.ok).toBe(true);
      const about = (word: string) => (result.notes ?? []).some((n) => n.includes(word));
      expect(about("StreamMaxLength")).toBe(false);
      expect(about("AlertEncrypted")).toBe(name !== "strict");
      expect(about("AlertExceedsMax")).toBe(name !== "strict");
    }, 60_000);
  });
});
