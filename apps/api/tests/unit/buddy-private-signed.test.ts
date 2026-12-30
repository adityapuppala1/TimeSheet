/** What the server checks about keys of Private chat (services/buddy/private/signed.ts), with real ones of the library, and with made-up ones that somebody changed. */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { BuddyPrivateDeviceKeys, BuddyPrivateIdentity, BuddyPrivateMasterKey, BuddyPrivateOneTimeKey } from "@timesheet/shared";
import { identityFits, keyOf, orderedJson, ownDeviceKeys, sameIdentity, signedByExactly, signedText, signingKeyOf, withoutSignatures, withSignature } from "../../src/services/buddy/private/signed.js";
import { accept, FakeDevice, FakeIdentity, signedBy } from "../helpers/private-library.js";

type Entry<T> = Record<string, Record<string, T>>;
const real = JSON.parse(readFileSync(path.resolve(import.meta.dirname, "../fixtures/buddy-private-library.json"), "utf8")) as {
  workspaceId: string;
  ana: string;
  upload: { device_keys: BuddyPrivateDeviceKeys; one_time_keys: Record<string, BuddyPrivateOneTimeKey>; fallback_keys: Record<string, BuddyPrivateOneTimeKey> }[];
  identity: [{ keys: BuddyPrivateIdentity }, unknown];
  approve: Entry<BuddyPrivateDeviceKeys>[];
  signatures: Entry<BuddyPrivateMasterKey>[];
};
const only = <T>(entry: Entry<T>): T => Object.values(Object.values(entry)[0])[0];

describe("with what the library really makes", () => {
  const user = `@${real.ana}:${real.workspaceId}`;
  const device = real.upload[0].device_keys;
  const { keys: identity } = real.identity[0];

  it("its device keys, one-time keys and fallback keys are signed by the device", () => {
    let checked = 0;
    for (const { device_keys: keys, one_time_keys: oneTime, fallback_keys: fallback } of real.upload.filter((one) => one.device_keys)) {
      expect(ownDeviceKeys(keys, keys.user_id, keys.device_id)).not.toBeNull();
      for (const key of [...Object.values(oneTime), ...Object.values(fallback)]) {
        expect(signedByExactly(key, keys.user_id, { [keys.device_id]: signingKeyOf(keys) })).toBe(true);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
  it("its identity fits the device that made it, and its two later signatures are right", () => {
    expect(identityFits(identity, user, device)).toBe(true);
    const own = keyOf(identity.self_signing_key);
    const approved = only(real.approve[0]);
    expect(signedByExactly(approved, user, { [own]: own })).toBe(true);
    expect(signedByExactly(only(real.signatures[0]), user, { [approved.device_id]: signingKeyOf(approved) })).toBe(true);
    expect(signedText(only(real.signatures[0]))).toBe(signedText(identity.master_key));
  });
});

describe("with keys somebody changed", () => {
  const user = "@ana:acme";
  const device = new FakeDevice(user, "11111111-1111-4111-8111-111111111111");
  const other = new FakeDevice(user, "22222222-2222-4222-8222-222222222222");
  const identity = new FakeIdentity(user, device);

  it("the text that is signed does not depend on the order of the names", () => {
    expect(orderedJson({ b: [1, { d: "é", c: null }], a: true })).toBe('{"a":true,"b":[1,{"c":null,"d":"é"}]}');
  });
  it("device keys: only of this person and this device, unchanged", () => {
    expect(ownDeviceKeys(device.keys, user, device.id)).toEqual(device.keys);
    expect(ownDeviceKeys(device.keys, "@ben:acme", device.id)).toBeNull();
    expect(ownDeviceKeys(device.keys, user, other.id)).toBeNull();
    expect(ownDeviceKeys({ ...device.keys, algorithms: ["m.olm.v1.curve25519-aes-sha2"] }, user, device.id)).toBeNull();
    expect(ownDeviceKeys({ ...device.keys, keys: { ...device.keys.keys, [`curve25519:${device.id}`]: other.own.key } }, user, device.id)).toBeNull();
    expect(ownDeviceKeys({ ...device.keys, signatures: {} }, user, device.id)).toBeNull();
  });
  it("a signature of the identity that comes with them is left out, and one of another person refuses them", () => {
    const signed = withSignature(device.keys, user, identity.own.key, "A".repeat(86));
    expect(ownDeviceKeys(signed, user, device.id)).toEqual(device.keys);
    expect(ownDeviceKeys({ ...device.keys, signatures: { ...device.keys.signatures, "@ben:acme": { [`ed25519:${other.id}`]: "A".repeat(86) } } }, user, device.id)).toBeNull();
  });
  it("exactly the signatures that are asked for: none missing, none wrong, none too many", () => {
    const { signatures } = device.keys;
    const asked = { [device.id]: device.own.key };
    expect(signedByExactly(device.keys, user, asked)).toBe(true);
    expect(signedByExactly(device.keys, user, { [device.id]: other.own.key })).toBe(false);
    expect(signedByExactly(device.keys, user, { ...asked, [other.id]: other.own.key })).toBe(false);
    expect(signedByExactly(withSignature(device.keys, user, "x", "A".repeat(86)), user, asked)).toBe(false);
    expect(signedByExactly({ ...device.keys, signatures: { ...signatures, "@ben:acme": {} } }, user, asked)).toBe(false);
    expect(signedByExactly(device.keys, user, { [device.id]: "not a key" })).toBe(false);
  });
  it("an identity: three keys of one person, the last two signed by the first", () => {
    const keys = identity.keys;
    const stranger = new FakeIdentity("@ben:acme", device).keys;
    const second = new FakeIdentity(user, device).keys;
    const fits = (over: Partial<BuddyPrivateIdentity>, by = device.keys) => identityFits({ ...keys, ...over }, user, by);
    expect(fits({})).toBe(true);
    expect(fits({ master_key: { ...keys.master_key, signatures: {} } })).toBe(true);
    expect(identityFits(stranger, user, device.keys)).toBe(false);
    expect(fits({ self_signing_key: second.self_signing_key })).toBe(false);
    expect(fits({ user_signing_key: second.user_signing_key })).toBe(false);
    expect(fits({ master_key: second.master_key })).toBe(false);
    // Signed by a device that is not the one that sends it.
    expect(fits({}, other.keys)).toBe(false);
    expect(fits({ master_key: withSignature(keys.master_key, user, device.id, "A".repeat(86)) })).toBe(false);
    // One key in two places.
    const twice = { ...keys.master_key, usage: ["self_signing"] };
    expect(fits({ self_signing_key: signedBy(twice, user, { [identity.main.key]: identity.main }) as never })).toBe(false);
  });
  it("adds a signature, and takes away those of devices that are gone", () => {
    const accepted = only(accept(identity.keys.master_key, other));
    const stored = withSignature(identity.keys.master_key, user, other.id, accepted.signatures[user][`ed25519:${other.id}`]);
    expect(Object.keys(stored.signatures[user])).toHaveLength(3);
    expect(sameIdentity({ ...identity.keys, master_key: stored }, identity.keys)).toBe(true);
    expect(withoutSignatures(stored, user, [other.id])).toEqual(identity.keys.master_key);
  });
});
