/** This browser's subscription follows whoever is signed in (src/lib/pwa/push.ts). The server and the browser are made up here. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DeviceRecord } from "../../src/lib/pwa/device-record";

const api = vi.hoisted(() => ({ view: vi.fn(), add: vi.fn(), check: vi.fn(), remove: vi.fn() }));
const box = vi.hoisted(() => ({ record: null as DeviceRecord | null }));
vi.mock("../../src/services/push-api", () => ({ pushApi: api }));
vi.mock("../../src/lib/pwa/device-record", () => ({
  readRecord: async () => box.record,
  writeRecord: async (r: DeviceRecord) => {
    box.record = r;
  },
  clearRecord: async () => {
    box.record = null;
  }
}));
const registration = vi.hoisted(() => ({ pushManager: { getSubscription: vi.fn(), subscribe: vi.fn() }, getNotifications: vi.fn() }));
vi.mock("../../src/lib/pwa/worker", () => ({ startWorker: async () => registration }));

import { endHere, keepInStep, PushFailed, pushSupport, switchOnHere } from "../../src/lib/pwa/push";
import { installState } from "../../src/lib/pwa/install";
import { signOut } from "../../src/lib/sign-out";

const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const lose = () => {
  current = null;
};
let current: { endpoint: string; unsubscribe: ReturnType<typeof vi.fn>; toJSON: () => object } | null;
const subscription = (endpoint: string) => {
  const one = { endpoint, toJSON: () => ({ endpoint, keys: { p256dh: "p", auth: "a" } }), unsubscribe: vi.fn(async () => lose()) };
  return one;
};
let permission: NotificationPermission;
const shown = { close: vi.fn() };

beforeEach(() => {
  current = null;
  box.record = null;
  permission = "granted";
  registration.pushManager.getSubscription.mockImplementation(async () => current);
  registration.pushManager.subscribe.mockImplementation(async () => (current = subscription("https://push.example/new")));
  registration.getNotifications.mockResolvedValue([shown]);
  api.add.mockResolvedValue({ id: "new-device" });
  api.check.mockResolvedValue({ state: "OFF", id: null });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { getRegistration: async () => registration, ready: Promise.resolve(registration) } });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { get permission() { return permission; }, requestPermission: async () => permission });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "serviceWorker");
});
const had = (userId: string, endpoint = "https://push.example/1") => {
  current = subscription(endpoint);
  box.record = { id: "d1", userId, endpoint };
};

describe("switching on", () => {
  it("subscribes, tells the server, and remembers whose it is", async () => {
    await switchOnHere("asha", KEY);
    expect(registration.pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: expect.objectContaining({ length: 65 }) });
    expect(box.record).toEqual({ id: "new-device", userId: "asha", endpoint: "https://push.example/new" });
  });
  it("leaves nothing behind when the person or the server refuses", async () => {
    permission = "denied";
    await expect(switchOnHere("asha", KEY)).rejects.toThrow(PushFailed);
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
    permission = "granted";
    api.add.mockRejectedValue(new Error("409"));
    await expect(switchOnHere("asha", KEY)).rejects.toThrow("409");
    expect([current, box.record]).toEqual([null, null]);
  });
  it("says what is in the way", () => {
    expect(pushSupport()).toBe("READY");
    permission = "denied";
    expect(pushSupport()).toBe("BLOCKED");
    vi.stubGlobal("PushManager", undefined);
    Reflect.deleteProperty(globalThis, "PushManager");
    expect(pushSupport()).toBe("NONE");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)");
    expect(pushSupport()).toBe("INSTALL_FIRST");
  });
  it.each(["Mozilla/5.0 (Linux; Android 16; wv) Chrome/133.0.0.0 Mobile Safari/537.36 TimeSphereApp/9.0.1", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) TimeSphereApp/9.0.1"])(
    "never in the phone app, which counts as installed: %s",
    (agent) => {
      vi.spyOn(navigator, "userAgent", "get").mockReturnValue(agent);
      expect(pushSupport()).toBe("STORE_APP");
      expect(installState()).toBe("INSTALLED");
    }
  );
  it("another browser is not taken for the phone app", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 16) Chrome/133.0.0.0 NotTimeSphereApp/1");
    expect(pushSupport()).toBe("READY");
  });
});

describe("at every start", () => {
  it("does nothing where nothing was switched on", async () => {
    await keepInStep("asha");
    expect(api.check).not.toHaveBeenCalled();
  });
  it("somebody else signed in: the former person's subscription ends, here and on the server", async () => {
    had("asha");
    const before = current!;
    await keepInStep("ravi");
    expect(api.check).toHaveBeenCalledWith("https://push.example/1");
    expect(before.unsubscribe).toHaveBeenCalled();
    expect(box.record).toBeNull();
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  });
  it("also when the server can't be reached", async () => {
    had("asha");
    api.check.mockRejectedValue(new Error("offline"));
    await keepInStep("ravi");
    expect([current, box.record]).toEqual([null, null]);
  });
  it("still on: stays", async () => {
    had("asha");
    api.check.mockResolvedValue({ state: "ON", id: "d1" });
    await keepInStep("asha");
    expect(box.record?.id).toBe("d1");
    expect(current).not.toBeNull();
  });
  it("removed from another device: ends here", async () => {
    had("asha");
    api.check.mockResolvedValue({ state: "OFF", id: null });
    await keepInStep("asha");
    expect([current, box.record]).toEqual([null, null]);
  });
  it.each([
    ["the server has a new key", () => api.check.mockResolvedValue({ state: "RENEW", id: "d1" })],
    ["the browser changed the address", () => {
      current = subscription("https://push.example/2");
    }],
    ["the browser lost it", lose]
  ])("%s: goes on without asking", async (_why, change) => {
    had("asha");
    change();
    api.view.mockResolvedValue({ publicKey: KEY, devices: [{ id: "d1" }] });
    await keepInStep("asha");
    expect(box.record).toEqual({ id: "new-device", userId: "asha", endpoint: "https://push.example/new" });
  });
  it("but not when the person removed it meanwhile, or took the permission back", async () => {
    had("asha");
    current = null;
    api.view.mockResolvedValue({ publicKey: KEY, devices: [] });
    await keepInStep("asha");
    expect(box.record).toBeNull();
    had("asha");
    current = null;
    permission = "denied";
    await keepInStep("asha");
    expect(registration.pushManager.subscribe).not.toHaveBeenCalled();
  });
});

describe("signing out", () => {
  it("ends it and closes what is on the screen, also without the server", async () => {
    had("asha");
    expect(await signOut({ endSession: () => Promise.reject(new Error("offline")), clearLocal: () => undefined })).toBe("unconfirmed");
    expect([current, box.record]).toEqual([null, null]);
    expect(shown.close).toHaveBeenCalled();
  });
  it("never fails or hangs over it", async () => {
    had("asha");
    registration.pushManager.getSubscription.mockRejectedValue(new Error("broken"));
    await expect(endHere()).resolves.toBeUndefined();
    registration.pushManager.getSubscription.mockImplementation(() => new Promise(() => undefined));
    expect(await signOut({ endSession: async () => undefined, clearLocal: () => undefined })).toBe("signed-out");
  });
});
