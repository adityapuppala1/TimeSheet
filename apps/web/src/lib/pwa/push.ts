/**
 * WHAT: this browser's push subscription, kept in step with who is signed in.
 *
 * A SUBSCRIPTION BELONGS TO THE BROWSER, not to a person. So it is ended here when somebody signs out, also when the server can't be reached, and when
 * somebody else signs in. The server ends its half by itself (services/push/), and the worker shows no words for a device that is not this one: any one of the three
 * is enough.
 */
import type { PushDeviceInput } from "@timesheet/shared";
import { pushApi } from "../../services/push-api";
import { clearRecord, readRecord, writeRecord } from "./device-record";
import { isInstalledApp, isIphone, isStoreApp } from "./install";
import { startWorker } from "./worker";

/** READY: can be switched on. BLOCKED: refused in the browser's settings. INSTALL_FIRST: an iPhone allows it for installed apps only.
 * STORE_APP: a web view has no web push, and the phone app has no push of its own yet. */
export type PushSupport = "READY" | "BLOCKED" | "INSTALL_FIRST" | "STORE_APP" | "NONE";

export function pushSupport(): PushSupport {
  if (isStoreApp()) return "STORE_APP";
  if (isIphone() && !isInstalledApp()) return "INSTALL_FIRST";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "NONE";
  return Notification.permission === "denied" ? "BLOCKED" : "READY";
}

const bytesOf = (base64url: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64url.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.codePointAt(0)!);
const current = async (): Promise<PushSubscription | null> => {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager?.getSubscription()) ?? null;
};

/** Why it did not work, in words for the person. */
export class PushFailed extends Error {}

/** Asks the browser for permission: only ever from a press of a button. */
export async function switchOnHere(userId: string, publicKey: string): Promise<void> {
  if ((await Notification.requestPermission()) !== "granted") throw new PushFailed("Your browser did not allow notifications. You can change that in the browser's settings for this site.");
  await subscribe(userId, publicKey);
}

async function subscribe(userId: string, publicKey: string): Promise<void> {
  const registration = await startWorker();
  if (!registration) throw new PushFailed("Notifications can't be switched on in this browser.");
  // A new one each time: an old one may belong to another key or another person.
  await (await current())?.unsubscribe();
  const ready = await navigator.serviceWorker.ready;
  const subscription = await ready.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(publicKey) }).catch(() => {
    throw new PushFailed("The browser could not reach its notification service. Try again later.");
  });
  try {
    const { id } = await pushApi.add(subscription.toJSON() as PushDeviceInput);
    await writeRecord({ id, userId, endpoint: subscription.endpoint });
  } catch (error) {
    await subscription.unsubscribe();
    throw error;
  }
}

/** Everything of a push that this browser holds. Never throws: signing out must not fail over it. */
export async function endHere(): Promise<void> {
  try {
    await clearRecord();
    if (!("serviceWorker" in navigator)) return;
    const registration = await navigator.serviceWorker.getRegistration();
    // What is still on the screen was for whoever signs out.
    for (const shown of (await registration?.getNotifications?.()) ?? []) shown.close();
    await (await registration?.pushManager?.getSubscription())?.unsubscribe();
  } catch {
    // The server's half and the worker's check hold without it.
  }
}

/** The browser or the server changed something by itself. The person had it on, so it goes on without a question. */
async function renew(id: string | undefined, userId: string): Promise<void> {
  if (pushSupport() !== "READY" || Notification.permission !== "granted") return endHere();
  const { publicKey, devices } = await pushApi.view();
  // Removed from the list meanwhile: then it stays off.
  return publicKey && devices.some((d) => d.id === id) ? subscribe(userId, publicKey) : endHere();
}

/** Once after signing in, and at every start of the app. */
export async function keepInStep(userId: string): Promise<void> {
  const [record, subscription] = await Promise.all([readRecord(), current().catch(() => null)]);
  if (!record && !subscription) return;
  if (record && record.userId !== userId) {
    // Tells the server too, which then deletes the other person's device.
    if (subscription) await pushApi.check(subscription.endpoint).catch(() => undefined);
    return endHere();
  }
  // A browser may change or lose the address at any time.
  if (!subscription || (record && record.endpoint !== subscription.endpoint)) return renew(record?.id, userId);
  const { state, id } = await pushApi.check(subscription.endpoint);
  if (state === "ON" && id) return writeRecord({ id, userId, endpoint: subscription.endpoint });
  return state === "RENEW" ? renew(id ?? record?.id, userId) : endHere();
}
