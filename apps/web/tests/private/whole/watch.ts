/**
 * Notes the secrets that a page makes, from outside of the product: the seeds of the library's keys (keys.ts says how the private keys are found with them), the browser's half of the
 * storage key as it is imported, and what HKDF makes of both halves. The page works on as before.
 */
import { appendFileSync } from "node:fs";
import type { BrowserContext } from "@playwright/test";
import { at, noteSecret, type Secret } from "./evidence.ts";

export async function watch(context: BrowserContext, seat: string) {
  await context.exposeBinding("__whole", (_source, what: Secret["what"], hex: string) => noteSecret({ what, hex, seat }));
  await context.addInitScript(() => {
    const tell = (what: string, bytes: ArrayBuffer | ArrayBufferView) => {
      const view = ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
      const hex = Array.from(view, (byte) => byte.toString(16).padStart(2, "0")).join("");
      void (window as any).__whole?.(what, hex);
    };
    const random = Crypto.prototype.getRandomValues;
    Crypto.prototype.getRandomValues = function (this: Crypto, into: any) {
      const out = random.call(this, into);
      if (into.byteLength === 32) tell("seed", into);
      return out;
    } as typeof random;
    const { importKey, deriveBits } = SubtleCrypto.prototype;
    SubtleCrypto.prototype.importKey = function (this: SubtleCrypto, ...given: any[]) {
      if (given[0] === "raw" && (given[2]?.name ?? given[2]) === "HKDF") tell("half", given[1]);
      return (importKey as any).apply(this, given);
    } as any;
    SubtleCrypto.prototype.deriveBits = async function (this: SubtleCrypto, ...given: any[]) {
      const out = await (deriveBits as any).apply(this, given);
      tell("derived", out);
      return out;
    } as any;
  });
  // What the browser itself asks for, wherever it goes: also the addresses of the pages, which never reach the API.
  context.on("request", (request) => {
    appendFileSync(at("asked.jsonl"), `${JSON.stringify({ seat, method: request.method(), url: request.url(), body: request.postDataBuffer()?.toString("base64") ?? null })}\n`);
  });
  context.on("console", (message) => appendFileSync(at("console.jsonl"), `${JSON.stringify({ seat, type: message.type(), text: message.text() })}\n`));
}
