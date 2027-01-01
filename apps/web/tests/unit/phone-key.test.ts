import { afterEach, describe, expect, it, vi } from "vitest";
import { hasPhoneKeys, phoneKey, PhoneKeyError } from "../../src/lib/phone-key";

const w = window as unknown as { TimeSphereKey?: unknown; webkit?: unknown };
afterEach(() => {
  delete w.TimeSphereKey;
  delete w.webkit;
});

/** An Android app that answers in the order the test says. */
function android(answers: (message: { id: number; kind: string }) => object) {
  const bridge = { onmessage: null as ((event: { data: string }) => void) | null, sent: [] as { id: number; kind: string }[], postMessage(text: string) {
    const message = JSON.parse(text) as { id: number; kind: string };
    bridge.sent.push(message);
    setTimeout(() => bridge.onmessage?.({ data: JSON.stringify({ id: message.id, ...answers(message) }) }), message.kind === "state" ? 10 : 0);
  } };
  w.TimeSphereKey = bridge;
  return bridge;
}

describe("the phone's sign-in key", () => {
  it("is not there in a browser", async () => {
    expect(hasPhoneKeys()).toBe(false);
    expect(await phoneKey.state()).toEqual({ available: "no", keys: [], many: false });
    await expect(phoneKey.sign("k1", "abc")).rejects.toMatchObject({ why: "unknown" });
  });
  it("gives each question its own answer on Android", async () => {
    android((m) => (m.kind === "state" ? { ok: true, available: "yes", key: null } : { ok: true, signature: "sig" }));
    const [state, signature] = await Promise.all([phoneKey.state(), phoneKey.sign("k1", "abc")]);
    expect(state.available).toBe("yes");
    expect(signature).toBe("sig");
  });
  it("says why the phone refused", async () => {
    android(() => ({ ok: false, why: "gone" }));
    await expect(phoneKey.sign("k1", "abc")).rejects.toBeInstanceOf(PhoneKeyError);
    await expect(phoneKey.sign("k1", "abc")).rejects.toMatchObject({ why: "gone" });
  });
  it("asks the iPhone app with the same words", async () => {
    const postMessage = vi.fn().mockResolvedValue({ ok: true, signature: "sig" });
    w.webkit = { messageHandlers: { timesphereKey: { postMessage } } };
    expect(await phoneKey.sign("k1", "abc")).toBe("sig");
    expect(postMessage).toHaveBeenCalledWith({ kind: "sign", keyId: "k1", challenge: "abc" });
  });
});
