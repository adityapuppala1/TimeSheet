/**
 * The public keys: a device gives its own, everybody who may write to a person asks for them, and takes one to begin with a device.
 *
 * WHAT A DEVICE SAYS IS ABOUT ITSELF, always the one of this browser, and is checked (signed.ts). Its device keys are given once and never changed, and there is one identity until
 * the person starts again.
 *
 * A REPEAT IS NOT A FAULT. When an answer is lost the library sends the same thing again and again until one comes. So the same thing gets the same answer, and what was added
 * to the stored keys since then stays.
 *
 * A ONE-TIME KEY IS GIVEN OUT ONCE. Its row is locked, and the key deleted from it in the same transaction. The empty row with its name stays for a while (`givenAt`): the
 * browser that never heard that its keys arrived sends them all again, and the one that was given out must not come back to be given to somebody else.
 */
import {
  BUDDY_PRIVATE_LIMITS,
  buddyLibraryUser,
  buddyPrivateClaimSchema,
  buddyPrivateIdentitySchema,
  buddyPrivateQuerySchema,
  buddyPrivateSignaturesSchema,
  buddyPrivateUploadSchema,
  personOfLibraryUser,
  type BuddyPrivateClaimed,
  type BuddyPrivateDeviceKeys,
  type BuddyPrivateInbox,
  type BuddyPrivateOneTimeKey,
  type BuddyPrivateQueried,
  type BuddyPrivateUploaded
} from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { privateNotFound, type BuddyPrivateCaller } from "../gate.js";
import { countPrivateClaim, mayClaimAgain } from "../limits.js";
import type { BuddyDb } from "../tx.js";
import { noteChanges, startsAgain, tellPrivate, type PrivateChange } from "./events.js";
import { mailPrivateDevice } from "./mail.js";
import { openDevices } from "./open-devices.js";
import { writableAmong } from "./people.js";
import { countDeviceChange, libraryNameOf, onThisDevice, privateSnapshot, privateTx, stillWaiting, thisDevice, wrongKeys, type DeviceRow, type OnThisDevice } from "./rows.js";
import { identityFits, keyOf, orderedJson, ownDeviceKeys, sameIdentity, signedByExactly, signedText, signingKeyOf, storedDeviceKeys, storedIdentity, withSignature } from "./signed.js";

/* ---------- One-time keys ---------- */

const GIVEN = "";
/** A repeat that is still on its way arrives long before that. One the library sends again names the key again, and then the row stays. */
const REMEMBER_GIVEN_MS = 24 * 3_600_000;

/** What the server has left of a device, for the inbox: the library makes new ones after it. */
export async function keysLeft(db: BuddyDb, deviceId: string): Promise<BuddyPrivateInbox["keys"]> {
  const [oneTime, unused] = await Promise.all([
    db.buddyPrivateKey.count({ where: { deviceId, fallback: false, value: { not: GIVEN } } }),
    db.buddyPrivateKey.count({ where: { deviceId, fallback: true, givenAt: null } })
  ]);
  return { oneTime, fallbackUnused: unused > 0 };
}

interface KeyRow {
  keyId: string;
  value: string;
  fallback: boolean;
}
const notThese = () => wrongKeys("These are not the keys of this device.");

async function storeKeys(tx: BuddyDb, deviceId: string, oneTime: [string, string][], fallback: [string, string][], now: Date): Promise<number> {
  const rows = (await tx.$queryRaw<(Omit<KeyRow, "fallback"> & { fallback: unknown })[]>`SELECT keyId, value, fallback FROM \`BuddyPrivateKey\` WHERE deviceId = ${deviceId} ORDER BY fallback, keyId FOR UPDATE`).map((row) => ({ ...row, fallback: Number(row.fallback) === 1 }));
  // The library counts the two kinds apart, so its first one-time key and its first fallback key have the same name.
  const named = (isFallback: boolean) => new Map(rows.filter((row) => row.fallback === isFallback).map((row) => [row.keyId, row.value]));
  const [known, knownFallback] = [named(false), named(true)];
  // The same name for another key: the browser has lost count, or somebody plays with it.
  const another = (there: Map<string, string>) => ([keyId, value]: [string, string]) => ![undefined, GIVEN, value].includes(there.get(keyId));
  if (oneTime.some(another(known)) || fallback.some(another(knownFallback))) throw notThese();

  const left = rows.filter((row) => !row.fallback && row.value !== GIVEN).length;
  // More than fit are left out without a word: a refusal would be sent again for ever.
  const added = oneTime.filter(([keyId]) => !known.has(keyId)).slice(0, Math.max(0, BUDDY_PRIVATE_LIMITS.oneTimeKeysMax - left));
  const newFallback = fallback.filter(([keyId]) => !knownFallback.has(keyId));
  if (newFallback.length > 0) await tx.buddyPrivateKey.deleteMany({ where: { deviceId, fallback: true } });
  const data = [...added.map(([keyId, value]) => ({ deviceId, keyId, value, fallback: false })), ...newFallback.map(([keyId, value]) => ({ deviceId, keyId, value, fallback: true }))];
  if (data.length > 0) await tx.buddyPrivateKey.createMany({ data });
  if (oneTime.length > 0) await tx.buddyPrivateKey.deleteMany({ where: { deviceId, fallback: false, value: GIVEN, givenAt: { lt: new Date(now.getTime() - REMEMBER_GIVEN_MS) }, keyId: { notIn: oneTime.map(([keyId]) => keyId) } } });
  return left + added.length;
}

/** POST /keys/upload. Goes on while Private chat is stopped: what waits for this device can still be read, and the library asks for this in between. */
export function uploadKeys(me: BuddyPrivateCaller, body: unknown): Promise<BuddyPrivateUploaded> {
  const { device_keys: given, one_time_keys: oneTime, fallback_keys: fallback } = buddyPrivateUploadSchema.parse(body);
  const name = libraryNameOf(me);
  return onThisDevice(me, async ({ tx, device }) => {
    let own = device.deviceKeys === null ? null : storedDeviceKeys(device.deviceKeys);
    const first = own === null;
    if (given) {
      const kept = ownDeviceKeys(given, name, device.id);
      if (!kept) throw notThese();
      if (own && signedText(own) !== signedText(kept)) throw wrongKeys("This device has other keys already. Remove it and set it up again.");
      own ??= kept;
    }
    if (!own) throw notThese();
    const signer = { [device.id]: signingKeyOf(own) };
    const asRows = (keys: Record<string, BuddyPrivateOneTimeKey>) =>
      Object.entries(keys).map(([keyId, key]): [string, string] => {
        if (!signedByExactly(key, name, signer)) throw notThese();
        return [keyId, orderedJson(key)];
      });
    const [keys, last] = [asRows(oneTime), asRows(fallback)];
    if (first) await tx.buddyPrivateDevice.update({ where: { id: device.id }, data: { deviceKeys: JSON.stringify(own) }, select: { id: true } });
    const count = await storeKeys(tx, device.id, keys, last, new Date());
    if (first) {
      // The main device waits for them, to compare.
      await countDeviceChange(tx, me.id);
      await tellPrivate(tx, [me.id]);
    }
    return { one_time_key_counts: { signed_curve25519: count } };
  });
}

/* ---------- Asking for the keys of people ---------- */

/** POST /keys/query */
export async function queryKeys(me: BuddyPrivateCaller, body: unknown): Promise<BuddyPrivateQueried> {
  const asked = Object.keys(buddyPrivateQuerySchema.parse(body).device_keys).flatMap((name) => personOfLibraryUser(name, me.orgId) ?? []);
  const here = await thisDevice(me);
  // A device that waits has nobody to write to yet.
  const others = here.state === "ACTIVE" ? await writableAmong(me, asked) : new Set<string>();
  const ids = [...others, ...(asked.includes(me.id) ? [me.id] : [])];
  const [people, devices] = await privateSnapshot((tx) =>
    Promise.all([
      tx.buddyPrivatePerson.findMany({ where: { userId: { in: ids } }, select: { userId: true, identityKeys: true } }),
      tx.buddyPrivateDevice.findMany({ where: { userId: { in: ids }, deviceKeys: { not: null }, ...openDevices() }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, userId: true, state: true, deviceKeys: true } })
    ])
  );
  const answer: BuddyPrivateQueried = { device_keys: {}, master_keys: {}, self_signing_keys: {}, user_signing_keys: {}, failures: {} };
  for (const userId of ids) {
    const own = userId === me.id;
    const name = buddyLibraryUser(userId, me.orgId);
    const identity = people.find((person) => person.userId === userId)?.identityKeys ?? null;
    const theirs = devices.filter((device) => device.userId === userId && (own || device.state === "ACTIVE"));
    if (!own && (identity === null || theirs.length === 0)) continue;
    answer.device_keys[name] = Object.fromEntries(theirs.map((device) => [device.id, storedDeviceKeys(device.deviceKeys!)]));
    if (identity === null) continue;
    const keys = storedIdentity(identity);
    answer.master_keys[name] = keys.master_key;
    answer.self_signing_keys[name] = keys.self_signing_key;
    if (own) answer.user_signing_keys[name] = keys.user_signing_key;
  }
  return answer;
}

const NAMES_AT_ONCE = 500;
/** For the nightly job (upkeep.ts): the names of keys that were given out more than a day ago, a few at a time, in the order in which everybody else locks them. */
export async function forgetGivenKeys(now: Date): Promise<{ deleted: number; more: boolean }> {
  const before = new Date(now.getTime() - REMEMBER_GIVEN_MS);
  const deleted = await privateTx((tx) => tx.$executeRaw`DELETE FROM \`BuddyPrivateKey\` WHERE fallback = false AND value = ${GIVEN} AND givenAt < ${before} ORDER BY deviceId, fallback, keyId LIMIT ${NAMES_AT_ONCE}`, true);
  return { deleted, more: deleted >= NAMES_AT_ONCE };
}

/** One key of this device, for good. When none is left, the fallback key, which stays. */
async function takeKey(tx: BuddyDb, deviceId: string, now: Date): Promise<[string, BuddyPrivateOneTimeKey] | null> {
  const [one] = await tx.$queryRaw<Pick<KeyRow, "keyId" | "value">[]>`
    SELECT keyId, value FROM \`BuddyPrivateKey\` WHERE deviceId = ${deviceId} AND fallback = false AND value <> ${GIVEN} ORDER BY keyId LIMIT 1 FOR UPDATE`;
  if (one) {
    await tx.buddyPrivateKey.update({ where: { deviceId_fallback_keyId: { deviceId, fallback: false, keyId: one.keyId } }, data: { value: GIVEN, givenAt: now }, select: { keyId: true } });
    return [one.keyId, JSON.parse(one.value) as BuddyPrivateOneTimeKey];
  }
  const [last] = await tx.$queryRaw<Pick<KeyRow, "keyId" | "value">[]>`SELECT keyId, value FROM \`BuddyPrivateKey\` WHERE deviceId = ${deviceId} AND fallback = true LIMIT 1 FOR UPDATE`;
  if (!last) return null;
  await tx.buddyPrivateKey.updateMany({ where: { deviceId, fallback: true, keyId: last.keyId, givenAt: null }, data: { givenAt: now } });
  return [last.keyId, JSON.parse(last.value) as BuddyPrivateOneTimeKey];
}

/** POST /keys/claim. Whoever is left out is left out without a word, and never a reason to refuse the others. */
export async function claimKeys(me: BuddyPrivateCaller, body: unknown): Promise<BuddyPrivateClaimed> {
  const wanted = Object.entries(buddyPrivateClaimSchema.parse(body).one_time_keys).flatMap(([name, devices]) => {
    const userId = personOfLibraryUser(name, me.orgId);
    return userId === null ? [] : Object.keys(devices).map((id) => ({ id, userId }));
  });
  if ((await thisDevice(me)).state !== "ACTIVE") throw stillWaiting();
  await countPrivateClaim(me);
  const may = (await writableAmong(me, wanted.map((device) => device.userId))).add(me.id);
  const rows = await prisma.buddyPrivateDevice.findMany({ where: { id: { in: wanted.map((device) => device.id) }, state: "ACTIVE" }, select: { id: true, userId: true } });
  // By id: two claims that name the same devices take their locks in the same order.
  const found = rows.filter((row) => may.has(row.userId) && wanted.some((device) => device.id === row.id && device.userId === row.userId)).sort((a, b) => (a.id < b.id ? -1 : 1));
  const devices: typeof found = [];
  for (const device of found) if (await mayClaimAgain(me, device.id)) devices.push(device);

  const taken = await privateTx(async (tx) => {
    const now = new Date();
    const all: { device: (typeof devices)[number]; key: [string, BuddyPrivateOneTimeKey] }[] = [];
    for (const device of devices) {
      const key = await takeKey(tx, device.id, now);
      if (key) all.push({ device, key });
    }
    return all;
  }, true);
  const answer: BuddyPrivateClaimed = { one_time_keys: {}, failures: {} };
  for (const { device, key } of taken) {
    const name = buddyLibraryUser(device.userId, me.orgId);
    answer.one_time_keys[name] = { ...answer.one_time_keys[name], [device.id]: { [key[0]]: key[1] } };
  }
  return answer;
}

/* ---------- The identity and its signatures ---------- */

/** The only entry of `{ person: { name: thing } }`, when the person is the caller. Another person's thing is nobody's business here. */
export function ownEntry<T>(signed: Record<string, Record<string, T>>, me: BuddyPrivateCaller): [string, T] {
  const [[person, things]] = Object.entries(signed);
  if (person !== libraryNameOf(me)) throw privateNotFound();
  return Object.entries(things)[0];
}

/** The keys of a device as they are stored, with the signature the person's identity gave it now. Refused when it is not that signature, or not those keys. */
export function signedDeviceKeys(stored: Pick<DeviceRow, "id" | "deviceKeys">, given: BuddyPrivateDeviceKeys, name: string, selfSigningKey: string): string {
  const own = stored.deviceKeys === null ? null : storedDeviceKeys(stored.deviceKeys);
  if (!own || given.device_id !== stored.id || signedText(own) !== signedText(given)) throw wrongKeys("The keys of this device are not the ones you compared. Compare them again.");
  if (!signedByExactly(given, name, { [selfSigningKey]: selfSigningKey })) throw wrongKeys("The signature for this device is not one of your own.");
  return JSON.stringify(withSignature(own, name, selfSigningKey, given.signatures[name][`ed25519:${selfSigningKey}`]));
}

async function beginIdentity({ tx, person, device }: OnThisDevice, name: string, input: ReturnType<typeof buddyPrivateIdentitySchema.parse>, signed: string): Promise<PrivateChange[]> {
  const own = storedDeviceKeys(device.deviceKeys!);
  if (!identityFits(input.keys, name, own)) throw wrongKeys("These are not the keys of one person, signed by themselves.");
  const now = new Date();
  await tx.buddyPrivateDevice.update({ where: { id: device.id }, data: { deviceKeys: signed, state: "ACTIVE", main: true, approvedAt: now }, select: { id: true } });
  const again = await startsAgain(tx, person.userId, person.identityVersion);
  await tx.buddyPrivatePerson.update({ where: { userId: person.userId }, data: { identityKeys: JSON.stringify(input.keys), identityVersion: { increment: 1 }, deviceVersion: { increment: 1 }, ...(again ? { startedAgainAt: now } : {}) }, select: { userId: true } });
  return [...(again ? [{ what: "STARTED_AGAIN" as const, deviceName: device.name }] : []), { what: "SET_UP", deviceName: device.name }];
}

/** POST /keys/identity: from the first device, once. It becomes the main one. When the person had an identity before and nobody pressed "Start again" (their devices were removed one by
 *  one, or somebody reset the account), this is where they start again, so the email about it goes out from here. After POST /start-again it has gone out already. */
export async function giveIdentity(me: BuddyPrivateCaller, body: unknown): Promise<void> {
  const input = buddyPrivateIdentitySchema.parse(body);
  const name = libraryNameOf(me);
  const [deviceId, given] = ownEntry(input.signatures, me);
  const startedAgain = await onThisDevice(me, async (here) => {
    const { tx, person, device } = here;
    if (deviceId !== device.id) throw privateNotFound();
    if (person.identityKeys !== null) {
      // The answer was lost. Everything is stored already, and signatures may have been added since.
      if (device.main && sameIdentity(storedIdentity(person.identityKeys), input.keys)) return false;
      throw wrongKeys("You have set up Private chat already. Ask to join with this device, or start again.");
    }
    const signed = signedDeviceKeys(device, given, name, keyOf(input.keys.self_signing_key));
    const changes = await beginIdentity(here, name, input, signed);
    await noteChanges(tx, me.id, changes);
    return changes.some(({ what }) => what === "STARTED_AGAIN");
  });
  if (startedAgain) runInBackground(mailPrivateDevice(me.id, "STARTED_AGAIN"), "buddy-private");
}

/** POST /keys/signatures: a device says that it accepts the person's own identity. */
export async function signIdentity(me: BuddyPrivateCaller, body: unknown): Promise<void> {
  const [key, given] = ownEntry(buddyPrivateSignaturesSchema.parse(body), me);
  const name = libraryNameOf(me);
  await onThisDevice(
    me,
    async ({ tx, person, device }) => {
      const identity = person.identityKeys === null ? null : storedIdentity(person.identityKeys);
      if (!identity || device.deviceKeys === null || key !== keyOf(identity.master_key) || signedText(identity.master_key) !== signedText(given)) throw wrongKeys("Your security key has changed. Compare the numbers again.");
      if (!signedByExactly(given, name, { [device.id]: signingKeyOf(storedDeviceKeys(device.deviceKeys)) })) throw wrongKeys("This signature is not one of this device.");
      const master_key = withSignature(identity.master_key, name, device.id, given.signatures[name][`ed25519:${device.id}`]);
      await tx.buddyPrivatePerson.update({ where: { userId: me.id }, data: { identityKeys: JSON.stringify({ ...identity, master_key }) }, select: { userId: true } });
    },
    true
  );
}
