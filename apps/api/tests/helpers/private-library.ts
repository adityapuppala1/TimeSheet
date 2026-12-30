/** Stands in for the browser's library in tests of Private chat: made-up keys, signed by Node as the library signs them. It holds nothing that could open a text. */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { BUDDY_OLM, type BuddyPrivateDeviceKeys, type BuddyPrivateIdentity, type BuddyPrivateMasterKey, type BuddyPrivateOneTimeKey } from "@timesheet/shared";
import { signedText } from "../../src/services/buddy/private/signed.js";

const plain = (bytes: Buffer) => bytes.toString("base64").replace(/=+$/, "");
export interface Signer {
  secret: KeyObject;
  /** 32 bytes, base64 without "=". */
  key: string;
}
export function signer(): Signer {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return { secret: privateKey, key: plain(Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url")) };
}
export const signature = (thing: object, by: Signer): string => plain(sign(null, Buffer.from(signedText({ signatures: {}, ...thing }), "utf8"), by.secret));
type Signatures = Record<string, Record<string, string>>;
/** The thing with exactly these signatures. */
export const signedBy = <T extends object>(thing: T, user: string, by: Record<string, Signer>): T & { signatures: Signatures } => {
  const bare = { ...thing, signatures: {} };
  return { ...bare, signatures: { [user]: Object.fromEntries(Object.entries(by).map(([name, one]) => [`ed25519:${name}`, signature(bare, one)])) } };
};

/** One device: its keys, and as many one-time keys as are asked for. */
export class FakeDevice {
  readonly own = signer();
  readonly keys: BuddyPrivateDeviceKeys;
  private readonly made = { oneTime: 0, fallback: 0 };
  constructor(
    readonly user: string,
    readonly id: string
  ) {
    this.keys = signedBy({ algorithms: [BUDDY_OLM, "m.megolm.v1.aes-sha2"], device_id: id, keys: { [`curve25519:${id}`]: plain(randomBytes(32)), [`ed25519:${id}`]: this.own.key }, user_id: user }, user, { [id]: this.own }) as BuddyPrivateDeviceKeys;
  }
  /** The library counts one-time and fallback keys apart, each from 0: the first of both has the same name. */
  oneTime = (count: number, over: object = {}) => this.make("oneTime", count, over);
  fallback = () => this.make("fallback", 1, { fallback: true });
  private make(kind: "oneTime" | "fallback", count: number, over: object): Record<string, BuddyPrivateOneTimeKey> {
    return Object.fromEntries(
      Array.from({ length: count }, () => {
        const id = Buffer.alloc(8);
        id.writeUInt32BE(this.made[kind]++, 4);
        return [`signed_curve25519:${plain(id)}`, signedBy({ key: plain(randomBytes(32)), ...over }, this.user, { [this.id]: this.own }) as BuddyPrivateOneTimeKey];
      })
    );
  }
}

/** The three keys of a person. */
export class FakeIdentity {
  readonly main = signer();
  readonly own = signer();
  readonly others = signer();
  readonly keys: BuddyPrivateIdentity;
  constructor(
    readonly user: string,
    device: FakeDevice
  ) {
    const part = (usage: string, { key }: Signer) => ({ keys: { [`ed25519:${key}`]: key }, usage: [usage], user_id: user });
    const byMain = { [this.main.key]: this.main };
    this.keys = {
      master_key: signedBy(part("master", this.main), user, { ...byMain, [device.id]: device.own }),
      self_signing_key: signedBy(part("self_signing", this.own), user, byMain),
      user_signing_key: signedBy(part("user_signing", this.others), user, byMain)
    } as unknown as BuddyPrivateIdentity;
  }
  /** What "They match" sends. */
  signDevice = (device: FakeDevice) => ({ [this.user]: { [device.id]: signedBy(device.keys, this.user, { [this.own.key]: this.own }) } });
  /** POST /keys/identity */
  begin = (device: FakeDevice) => ({ keys: this.keys, signatures: this.signDevice(device) });
}
/** POST /keys/signatures: a device accepts an identity. */
export const accept = (master: BuddyPrivateMasterKey, device: FakeDevice, user = device.user) => ({ [user]: { [Object.values(master.keys)[0]]: signedBy(master, device.user, { [device.id]: device.own }) } });
