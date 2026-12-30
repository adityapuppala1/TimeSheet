/** The browser's cryptography, as webcrypto.ts calls it, against published answers; envelope, commitment and numbers against files of our own. */
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./help.ts";

const file = (name: string) => JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", name), "utf8"));
const probe = async (page: Page, origin: string) => {
  await page.goto(`${origin}/probe.html`);
  await page.waitForFunction(() => window.parts);
};

test("HKDF of RFC 5869, HMAC of RFC 4231, AES-256-GCM of NIST", async ({ page, site }) => {
  await probe(page, site.origin);
  const { hkdf, hmac, gcm } = file("published.json");
  const got = await page.evaluate(async ({ hkdf, hmac, gcm }) => {
    const { webcrypto } = window.parts;
    const bytes = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (two) => parseInt(two, 16));
    const hex = (all: Uint8Array) => [...all].map((one) => one.toString(16).padStart(2, "0")).join("");
    const out: Record<string, unknown[]> = { hkdf: [], hmac: [], fits: [], gcm: [], opened: [], changed: [] };
    for (const one of hkdf) out.hkdf.push(hex(await webcrypto.derivedBytes(await webcrypto.secretFrom(bytes(one.ikm)), bytes(one.salt), bytes(one.info), one.okm.length / 2)));
    for (const one of hmac) {
      const key = await webcrypto.hmacKey(bytes(one.key));
      const whole = await webcrypto.hmac(key, bytes(one.data));
      out.hmac.push(hex(whole));
      const wrong = whole.slice();
      wrong[31] ^= 1;
      out.fits.push([await webcrypto.hmacFits(key, bytes(one.data), whole), await webcrypto.hmacFits(key, bytes(one.data), wrong)]);
    }
    for (const one of gcm) {
      const key = await crypto.subtle.importKey("raw", bytes(one.key), "AES-GCM", false, ["encrypt", "decrypt"]);
      const sealed = await webcrypto.sealBytes(key, bytes(one.iv), bytes(one.aad), bytes(one.plain));
      out.gcm.push(hex(sealed));
      out.opened.push(hex(await webcrypto.openBytes(key, bytes(one.iv), bytes(one.aad), sealed)));
      sealed[0] ^= 1;
      out.changed.push(await webcrypto.openBytes(key, bytes(one.iv), bytes(one.aad), sealed).then(() => "opened", () => "refused"));
    }
    return out;
  }, { hkdf, hmac, gcm });
  expect(got.hkdf).toEqual(hkdf.map((one: any) => one.okm));
  expect(got.hmac).toEqual(hmac.map((one: any) => one.mac));
  expect(got.fits).toEqual(hmac.map(() => [true, false]));
  expect(got.gcm).toEqual(gcm.map((one: any) => one.sealed));
  expect(got.opened).toEqual(gcm.map((one: any) => one.plain));
  expect(got.changed).toEqual(gcm.map(() => "refused"));
});

test("our own files: an envelope from the past still opens, and both numbers are the same", async ({ page, site }) => {
  await probe(page, site.origin);
  const { envelopes, security, device } = file("ours.json");
  const got = await page.evaluate(async ({ envelopes, security, device }) => {
    const { readEnvelope, securityNumber, deviceNumber } = window.parts;
    return {
      read: await Promise.all(envelopes.map((one: any) => readEnvelope(one.content, { ...one.expected, commitment: one.commitment }))),
      security: await securityNumber(security.workspace, security.people),
      turned: await securityNumber(security.workspace, [...security.people].reverse()),
      device: await deviceNumber(device.workspace, device.person, device.joining)
    };
  }, { envelopes, security, device });
  for (const [at, one] of envelopes.entries()) expect(got.read[at]).toMatchObject({ ok: true, hash: one.hash, message: one.message });
  expect([got.security, got.turned]).toEqual([security.number, security.number]);
  expect(got.device).toBe(device.number);
});

const common = { v: 1, workspace: "w1", from: "u1", fromDevice: "A1", to: "u2", id: "5b0f7e8e-3a0c-4c39-8d0e-0b6a4a1f2c3d", n: 1, prev: null, seen: {}, at: "2026-12-30T10:00:00.000Z", kind: "TEXT" };
const seen = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`5b0f7e8e-3a0c-4c39-8d0e-0b6a4a1f2c${10 + i}`, Number.MAX_SAFE_INTEGER]));

test("what is packed: the right commitment and hash, one of five sizes, the longest text fits", async ({ page, site }) => {
  await probe(page, site.origin);
  const texts = ["a", "a".repeat(100), "ß👋\n\"\\", "a".repeat(900), "a".repeat(8000), "€".repeat(8000), "\u0001".repeat(8000), "\ud800".repeat(8000), "\"".repeat(8000)];
  const bodies = texts.map((text) => ({ ...common, text, ...(text.length === 8000 ? { seen } : {}) }));
  const packed = await page.evaluate(async (bodies) => {
    const out = [];
    for (const body of bodies) {
      const one = await window.parts.packEnvelope(body);
      const back = await window.parts.readEnvelope(one.content, { workspace: "w1", me: "u2", other: "u1", sender: { person: "u1", device: "A1" }, commitment: one.commitment });
      out.push({ ...one, bytes: new TextEncoder().encode(JSON.stringify(one.content)).length, same: back.ok && back.message.text === body.text && back.hash === one.hash });
    }
    return out;
  }, bodies);
  for (const one of packed) {
    const opening = Buffer.from(one.content.opening, "base64");
    expect(opening.length).toBe(32);
    expect(one.commitment).toBe(createHmac("sha256", opening).update(one.content.body, "utf8").digest("base64").replace("=", ""));
    expect(one.hash).toBe(createHash("sha256").update(one.content.body, "utf8").digest("base64").replace("=", ""));
    expect(one.same).toBe(true);
  }
  expect(packed.map((one) => one.bytes)).toEqual([1024, 1024, 1024, 4096, 16384, 65536, 65536, 65536, 65536]);
  expect(new Set(packed.map((one) => one.content.opening)).size).toBe(packed.length);
  await expect(page.evaluate((body) => window.parts.packEnvelope(body), { ...common, text: "a".repeat(8001) })).rejects.toThrow("NOT_A_MESSAGE");
});

test("one bit turned in a commitment, an opening or a body: refused", async ({ page, site }) => {
  await probe(page, site.origin);
  const [{ content, expected, commitment }] = file("ours.json").envelopes;
  const flips = await page.evaluate(async ({ content, expected, commitment }) => {
    const { webcrypto, readEnvelope } = window.parts;
    const opened: string[] = [];
    const attempt = async (what: string, change: object, other = commitment) => {
      if ((await readEnvelope({ ...content, ...change }, { ...expected, commitment: other })).ok) opened.push(what);
    };
    for (let bit = 0; bit < 256; bit++) {
      const turn = (text: string) => { const all = webcrypto.fromBase64(text); all[bit >> 3] ^= 1 << (bit % 8); return webcrypto.toBase64(all); };
      await attempt(`commitment ${bit}`, {}, turn(commitment));
      await attempt(`opening ${bit}`, { opening: turn(content.opening) });
    }
    for (let at = 0; at < content.body.length; at++)
      for (let bit = 0; bit < 7; bit++) await attempt(`body ${at}.${bit}`, { body: content.body.slice(0, at) + String.fromCharCode(content.body.charCodeAt(at) ^ (1 << bit)) + content.body.slice(at + 1) });
    return opened;
  }, { content, expected, commitment });
  expect(flips).toEqual([]);
});

test("the length on the wire says only which of the five sizes it was", async ({ seat }) => {
  const asha = await seat("u1", "A1"), ben = await seat("u2", "B1");
  await asha.send("u2", "start");
  await ben.receive();
  await ben.send("u1", "answer");
  await asha.receive();
  const lengths: number[] = [];
  for (const text of ["a", "a".repeat(100), "a".repeat(600)]) {
    await asha.send("u2", text);
    lengths.push(Object.values<any>(ben.inbox.splice(0)[0].copy.ciphertext)[0].body.length);
  }
  expect(new Set(lengths).size).toBe(1);
});
