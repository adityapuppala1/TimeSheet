/** What a phone signs, and which keys are taken. The rules around it: tests/integration/device-keys.integration.test.ts. */
import { createSign, generateKeyPairSync } from "node:crypto";
import { DEVICE_KEY_LIMITS, deviceKeyAddSchema, deviceKeyMessage, type DeviceKeyMessage } from "@timesheet/shared";
import { describe, expect, it } from "vitest";
import { isSignedBy, NOBODYS_KEY, publicKeyHashOf, readPublicKey } from "../../src/services/device-keys/signature.js";

const MESSAGE: DeviceKeyMessage = { purpose: "sign-in", origin: "https://acme.example.com", workspaceId: "11111111-1111-4111-8111-111111111111", keyId: "22222222-2222-4222-8222-222222222222", challenge: "A".repeat(43) };
const phone = (namedCurve = "prime256v1") => {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve });
  return { publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), sign: (text: string, how = "sha256") => createSign(how).update(text, "utf8").sign(privateKey).toString("base64") };
};

describe("the message", () => {
  it("is six lines and nothing after them", () => {
    expect(deviceKeyMessage(MESSAGE)).toBe(`timesphere-device-key-v1\nsign-in\nhttps://acme.example.com\n11111111-1111-4111-8111-111111111111\n22222222-2222-4222-8222-222222222222\n${"A".repeat(43)}`);
  });
  it("has no part with a line break, and none that is empty", () => {
    for (const over of [{ origin: "https://a\nsign-in" }, { keyId: "x\r" }, { workspaceId: "" }]) expect(() => deviceKeyMessage({ ...MESSAGE, ...over })).toThrow();
  });
});

describe("a signature", () => {
  it("counts for its key and its message only", () => {
    const [mine, other] = [phone(), phone()];
    const signature = mine.sign(deviceKeyMessage(MESSAGE));
    expect(isSignedBy(mine.publicKey, MESSAGE, signature)).toBe(true);
    expect(isSignedBy(other.publicKey, MESSAGE, signature)).toBe(false);
    expect(isSignedBy(NOBODYS_KEY, MESSAGE, signature)).toBe(false);
    for (const over of [{ purpose: "add" as const }, { origin: "https://acme.example.com:8443" }, { workspaceId: "other" }, { keyId: "other" }, { challenge: "B".repeat(43) }]) expect(isSignedBy(mine.publicKey, { ...MESSAGE, ...over }, signature), JSON.stringify(over)).toBe(false);
  });
  it("of another hash, or that is none at all, is wrong and no fault", () => {
    const mine = phone();
    expect(isSignedBy(mine.publicKey, MESSAGE, mine.sign(deviceKeyMessage(MESSAGE), "sha512"))).toBe(false);
    for (const junk of ["", "AAAA", Buffer.alloc(64, 1).toString("base64")]) expect(isSignedBy(mine.publicKey, MESSAGE, junk)).toBe(false);
  });
});

describe("a public key", () => {
  it("has to be a P-256 one", () => {
    const { publicKey } = phone();
    expect(readPublicKey(publicKey)).toBe(publicKey);
    expect(publicKeyHashOf(publicKey)).toMatch(/^[0-9a-f]{64}$/);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const ed = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64");
    for (const wrong of [phone("secp384r1").publicKey, phone("secp256k1").publicKey, rsa, ed, "AAAA", ""]) expect(readPublicKey(wrong)).toBeNull();
  });
  it("comes with a name somebody can read", () => {
    const body = { keyId: MESSAGE.keyId, challenge: MESSAGE.challenge, kind: "APP_ANDROID", publicKey: phone().publicKey, signature: "AAAA" };
    expect(deviceKeyAddSchema.parse({ ...body, name: " Pixel 8 " }).name).toBe("Pixel 8");
    for (const name of ["", "   ", "a\nb", "a\u0000b", "x".repeat(DEVICE_KEY_LIMITS.nameMax + 1)]) expect(deviceKeyAddSchema.safeParse({ ...body, name }).success).toBe(false);
    expect(deviceKeyAddSchema.safeParse({ ...body, name: "Pixel", kind: "WEB" }).success).toBe(false);
  });
});
