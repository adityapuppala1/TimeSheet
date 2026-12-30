/**
 * WHAT: the browser's own cryptography, in the few forms Private chat needs beside the library. Nothing is calculated here: every function is
 * one call of WebCrypto, so that the known answers in tests/private/ check exactly what the other files use.
 */
type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();
export const utf8 = (text: string): Bytes => encoder.encode(text);
export const randomBytes = (count: number): Bytes => crypto.getRandomValues(new Uint8Array(count));

/** Without "=", as the library writes its keys. */
export const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll("=", "");
export const fromBase64 = (text: string): Bytes => Uint8Array.from(atob(text), (sign) => sign.charCodeAt(0));

export const sha256 = async (bytes: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

const HMAC = { name: "HMAC", hash: "SHA-256" };
export const hmac = async (key: CryptoKey, bytes: Bytes): Promise<Bytes> => new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
export const hmacKey = (key: Bytes): Promise<CryptoKey> => crypto.subtle.importKey("raw", key, HMAC, false, ["sign", "verify"]);
/** Compares in the browser, in the same time for every wrong answer. */
export const hmacFits = (key: CryptoKey, bytes: Bytes, expected: Bytes): Promise<boolean> => crypto.subtle.verify("HMAC", key, expected, bytes);

/** A secret that can only be derived from, and never be read again, not by us either. */
export const secretFrom = (bytes: Bytes): Promise<CryptoKey> => crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveBits", "deriveKey"]);
const hkdf = (salt: Bytes, info: Bytes) => ({ name: "HKDF", hash: "SHA-256", salt, info });
export const derivedBytes = async (secret: CryptoKey, salt: Bytes, info: Bytes, count: number): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.deriveBits(hkdf(salt, info), secret, count * 8));
export const derivedSealKey = (secret: CryptoKey, salt: Bytes, info: Bytes): Promise<CryptoKey> =>
  crypto.subtle.deriveKey(hkdf(salt, info), secret, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
export const derivedNameKey = (secret: CryptoKey, salt: Bytes, info: Bytes): Promise<CryptoKey> =>
  crypto.subtle.deriveKey(hkdf(salt, info), secret, { ...HMAC, length: 256 }, false, ["sign"]);

/** AES-GCM. `about` is not hidden, but the text opens only together with it. */
export const sealBytes = async (key: CryptoKey, iv: Bytes, about: Bytes, plain: Bytes): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: about }, key, plain));
export const openBytes = async (key: CryptoKey, iv: Bytes, about: Bytes, sealed: Bytes): Promise<Bytes> =>
  new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: about }, key, sealed));
