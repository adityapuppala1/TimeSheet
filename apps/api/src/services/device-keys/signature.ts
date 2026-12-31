/** The arithmetic of a phone's key: is it one of the kind we take, and did it sign this? EC P-256, ECDSA with SHA-256, signatures as DER. */
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { deviceKeyMessage, type DeviceKeyMessage } from "@timesheet/shared";

/** The key in the one way we write it, or null: another curve, another kind of key, or no key at all. */
export function readPublicKey(base64: string): string | null {
  try {
    const key = createPublicKey({ key: Buffer.from(base64, "base64"), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    return key.export({ format: "der", type: "spki" }).toString("base64");
  } catch {
    return null;
  }
}
export const publicKeyHashOf = (publicKey: string): string => createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex");

export function isSignedBy(publicKey: string, message: DeviceKeyMessage, signature: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
    return verify("sha256", Buffer.from(deviceKeyMessage(message), "utf8"), { key, dsaEncoding: "der" }, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

/** Nobody has its other half. A question about a key we don't know is checked against it, so that the answer takes as long as for one we know. */
export const NOBODYS_KEY = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
