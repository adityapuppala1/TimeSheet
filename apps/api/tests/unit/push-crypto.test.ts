/** Push notifications: the encryption and the server's key, against the examples of the RFCs. */
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parsePushKey, pushContactOf, pushContactProblem, pushKeyBootProblem } from "../../src/config/push-key.js";
import { encryptPush, parseTarget, PLAIN_BYTES } from "../../src/services/push/encrypt.js";
import { pushKeysFrom, vapidHeader } from "../../src/services/push/keys.js";

const b = (value: string) => Buffer.from(value, "base64url");
/** RFC 8291, section 5 and appendix A. */
const RFC = {
  plain: "When I grow up, I want to be a watermelon",
  serverPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  serverPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  browserPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  browserPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  message:
    "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
};

/** The browser's side, written from the RFC and not from encrypt.ts. */
function open(message: Buffer, privateKey: Buffer, auth: Buffer): Buffer {
  const salt = message.subarray(0, 16);
  const point = message.subarray(21, 21 + message[20]);
  const sealed = message.subarray(21 + message[20]);
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(privateKey);
  const derive = (secret: Buffer, from: Buffer, info: Buffer, size: number) => Buffer.from(hkdfSync("sha256", secret, from, info, size));
  const secret = derive(ecdh.computeSecret(point), auth, Buffer.concat([Buffer.from("WebPush: info\0"), ecdh.getPublicKey(), point]), 32);
  const decipher = createDecipheriv("aes-128-gcm", derive(secret, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16), derive(secret, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  decipher.setAuthTag(sealed.subarray(-16));
  const record = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  return record.subarray(0, record.lastIndexOf(2));
}

describe("encryption", () => {
  const target = parseTarget({ p256dh: RFC.browserPublic, auth: RFC.auth })!;

  it("gives exactly the message of RFC 8291's example", () => {
    const sealed = encryptPush(Buffer.from(RFC.plain), target, { privateKey: b(RFC.serverPrivate), salt: b(RFC.salt), padTo: RFC.plain.length });
    expect(sealed.toString("base64url")).toBe(RFC.message);
    expect(sealed.subarray(21, 86).toString("base64url")).toBe(RFC.serverPublic);
  });

  it("can be opened by the browser, and by nobody with another secret", () => {
    const sealed = encryptPush(Buffer.from(RFC.plain), target);
    expect(open(sealed, b(RFC.browserPrivate), target.auth).toString()).toBe(RFC.plain);
    expect(() => open(sealed, b(RFC.browserPrivate), randomBytes(16))).toThrow();
  });

  it("is always as long, whatever it says, below what a push service must take", () => {
    const lengths = ["", "x", "x".repeat(PLAIN_BYTES)].map((text) => encryptPush(Buffer.from(text), target).length);
    expect(new Set(lengths).size).toBe(1);
    expect(lengths[0]).toBeLessThanOrEqual(4096);
    expect(() => encryptPush(Buffer.alloc(PLAIN_BYTES + 1), target)).toThrow("too long");
  });

  it("takes a new key and salt each time", () => {
    const [one, two] = [encryptPush(Buffer.from("a"), target), encryptPush(Buffer.from("a"), target)];
    expect(one.subarray(0, 16).equals(two.subarray(0, 16))).toBe(false);
    expect(one.subarray(21, 86).equals(two.subarray(21, 86))).toBe(false);
  });

  it("refuses keys that no browser gives", () => {
    const point = b(RFC.browserPublic);
    const off = Buffer.from(point);
    off[40] ^= 1;
    for (const p256dh of ["", "AAAA", point.subarray(1).toString("base64url"), off.toString("base64url"), Buffer.alloc(65).toString("base64url")]) expect(parseTarget({ p256dh, auth: RFC.auth }), p256dh).toBeNull();
    expect(parseTarget({ p256dh: RFC.browserPublic, auth: "AAAA" })).toBeNull();
  });
});

describe("the server's key", () => {
  const secret = createECDH("prime256v1");
  secret.generateKeys();
  const hex = secret.getPrivateKey("hex").padStart(64, "0");

  it("is read from hex and from base64url, and gives the public point", () => {
    const one = pushKeysFrom(hex, "mailto:it@example.com")!;
    const two = pushKeysFrom(Buffer.from(hex, "hex").toString("base64url"), "mailto:it@example.com")!;
    expect(one.publicKey).toBe(secret.getPublicKey().toString("base64url"));
    expect(two).toMatchObject({ publicKey: one.publicKey, keyId: one.keyId });
    expect(b(one.publicKey)).toHaveLength(65);
  });

  it("signs a header as RFC 8292 wants it: for the service, for at most a day, with the contact", () => {
    const now = 1_800_000_000;
    const keys = pushKeysFrom(hex, "mailto:it@example.com")!;
    const [, token, key] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(vapidHeader(keys, "https://fcm.googleapis.com", now))!;
    const [head, claims, signature] = token.split(".");
    expect(JSON.parse(b(head).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    const { aud, exp, sub } = JSON.parse(b(claims).toString()) as Record<string, unknown>;
    expect({ aud, sub }).toEqual({ aud: "https://fcm.googleapis.com", sub: "mailto:it@example.com" });
    expect(exp).toBeGreaterThan(now);
    expect(exp).toBeLessThanOrEqual(now + 86_400);
    const point = b(key);
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, b(signature))).toBe(true);
  });

  it("verifies RFC 8292's own example the same way, so the check above means something", () => {
    const example = "eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA";
    const point = b("BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs");
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") }, format: "jwk" });
    const [head, claims, signature] = example.split(".");
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, b(signature))).toBe(true);
  });

  it("is refused at boot when malformed or used twice, without saying the key", () => {
    expect(parsePushKey(undefined)).toBeNull();
    expect(parsePushKey("  ")).toBeNull();
    for (const bad of ["abc", "0".repeat(64), "f".repeat(64), `${hex}00`]) {
      const said = pushKeyBootProblem(bad, []);
      expect(said, bad).toContain("openssl rand -hex 32");
      expect(said).not.toContain(bad);
    }
    const said = pushKeyBootProblem(hex, [["ENCRYPTION_KEY", "aa"], ["HR_DATA_KEYS", `v1:${hex.toUpperCase()}`]]);
    expect(said).toContain("HR_DATA_KEYS");
    expect(said).not.toContain(hex);
    expect(pushKeyBootProblem(hex, [["ENCRYPTION_KEY", undefined]])).toBeNull();
  });

  it("without a contact, takes the app's own https address, and is off when there is none", () => {
    expect(pushContactOf("", "https://time.example.com")).toBe("https://time.example.com");
    expect(pushContactOf("mailto:it@example.com", "http://localhost:5173")).toBe("mailto:it@example.com");
    expect(pushContactOf("", "http://localhost:5173")).toBeNull();
    expect(pushKeysFrom(hex, null)).toBeNull();
    expect(pushContactProblem("it@example.com")).toContain("mailto:");
    expect(pushContactProblem("")).toBeNull();
  });
});
